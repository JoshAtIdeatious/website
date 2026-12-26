# reprint.py old.jpg new.jpg out_dir : swaps the map on the canvas in home-wide.jpg and home-tall.jpg for a new print.
# old.jpg is the flat print now in those pictures and new.jpg its replacement (render.mjs --print 1 saves one).
# Whatever the room did to the old print (light, softness, grain) is measured by comparing the two, then done to the new one.
import sys, json, os, numpy as np
from PIL import Image, ImageDraw, ImageFilter
HERE=os.path.dirname(os.path.abspath(__file__)); old,new,out=sys.argv[1:4]
lin=lambda a: np.where(a<=.04045,a/12.92,((a+.055)/1.055)**2.4)
srgb=lambda a: np.where(a<=.0031308,a*12.92,1.055*np.clip(a,1e-9,None)**(1/2.4)-.055)
def blur(a,s):                                   # Gaussian, on real numbers (Pillow's works on whole ones only)
    n=int(3*s)+2; p=np.pad(a,((n,n),(n,n),(0,0)),'edge'); H,W=p.shape[:2]; f=lambda k:np.exp(-2*(np.pi*s*k)**2)
    F=np.fft.rfft2(p,axes=(0,1))*(f(np.fft.fftfreq(H))[:,None]*f(np.fft.rfftfreq(W))[None])[...,None]
    return np.fft.irfft2(F,(H,W),axes=(0,1))[n:-n,n:-n].astype(np.float32)
def homog(src,dst):
    A=[];b=[]
    for (x,y),(u,v) in zip(src,dst): A+=[[x,y,1,0,0,0,-u*x,-u*y],[0,0,0,x,y,1,-v*x,-v*y]]; b+=[u,v]
    return np.append(np.linalg.solve(np.array(A,float),np.array(b,float)),1).reshape(3,3)
hang=json.load(open(HERE+'/../../regions/queenstown-milford.json'))['wall']['hang']
for shape in ('wide','tall'):
    q=hang[shape]['quad']; im=Image.open(f'{HERE}/../home-{shape}.jpg').convert('RGB'); ss=3
    x0,y0=[int(min(p[i] for p in q))-4 for i in (0,1)]; x1,y1=[int(max(p[i] for p in q))+5 for i in (0,1)]; w,h=x1-x0,y1-y0
    here=np.asarray(im.crop((x0,y0,x1,y1)),dtype=np.float32)/255
    def seen(f):                                 # the flat print as the camera sees it
        p=Image.open(f).convert('RGB'); a,b=p.size; A=homog(q,[(0,0),(a,0),(a,b),(0,b)])@np.array([[1/ss,0,x0],[0,1/ss,y0],[0,0,1]]); A/=A[2,2]
        return lin(np.asarray(p.transform((w*ss,h*ss),Image.PERSPECTIVE,A.flatten()[:8],Image.BICUBIC).resize((w,h),Image.BOX),dtype=np.float32)/255)*.93+.0088
    m=Image.new('L',(w*4,h*4)); ImageDraw.Draw(m).polygon([((x-x0)*4,(y-y0)*4) for x,y in q],fill=255); inside=(np.asarray(m.resize((w,h),Image.BOX),dtype=np.float32)/255)[...,None]
    core=(np.asarray(Image.fromarray((inside[...,0]*255).astype('uint8')).filter(ImageFilter.MinFilter(9)),dtype=np.float32)/255)[...,None]*(inside>.999)
    a,b=seen(old),seen(new); P=lin(here); best=None
    for s in (.6,.9,1.2,1.5,1.8,2.2):            # how soft the print is in the photo
        o=blur(a,s); light=blur(P*core,45)/np.maximum(blur(o*core,45),1e-4); e=srgb(np.clip(o*light,0,1))-here; err=float((e*core).std()); best=min(best or (9,),(err,s))
    s=best[1]; o=blur(a,s); light=blur(P*core,45)/np.maximum(blur(o*core,45),1e-4); made=srgb(np.clip(blur(b,s)*light,0,1))
    flat=blur(np.abs(o-blur(o,4)).mean(2,keepdims=True),4); calm=(core[...,0]>0)&(flat[...,0]<np.quantile(flat[...,0][core[...,0]>0],.1))    # plain water shows the grain on its own
    g=here.mean(2,keepdims=True); amp=float((g-blur(g,3))[calm].std()); p=made.mean(2,keepdims=True); own=float((p-blur(p,3))[calm].std()); amp=max(0,amp**2-own**2)**.5
    n=blur(np.random.default_rng(3).normal(0,1,(h,w,1)).astype(np.float32),.7); n*=amp/n.std()
    k=blur(core,1); res=here*(1-k)+np.clip(made+n,0,1)*k
    im.paste(Image.fromarray((res*255+.5).astype('uint8')),(x0,y0)); im.save(f'{out}/home-{shape}.jpg',quality=93)
    print(shape,'fit error',round(best[0]*255,1),'of 255, softness',s,'grain',round(amp*255,2),'light',np.round(light[core[...,0]>0].mean(0),2))

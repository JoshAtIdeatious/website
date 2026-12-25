# hang.py ids... : sets the flat print into a real room photo, taking the room's own light, focus and grain
import os, sys, numpy as np
from PIL import Image, ImageFilter, ImageDraw
SP=os.environ['HANG_DIR'].rstrip('/')+'/'   # holds un/b/27.jpg (the room photo, 4800 px wide) and comp/print.jpg (the flat map)
lin=lambda a: np.where(a<=.04045,a/12.92,((a+.055)/1.055)**2.4)
srgb=lambda a: np.where(a<=.0031308,a*12.92,1.055*np.clip(a,0,None)**(1/2.4)-.055)
def arr(im): return np.asarray(im,dtype=np.float32)/255
def blur(m,s): return arr(Image.fromarray((np.clip(m,0,1)*255).astype('uint8')).filter(ImageFilter.GaussianBlur(s)))
def homog(src,dst):   # maps src points to dst points
    A=[];b=[]
    for (x,y),(u,v) in zip(src,dst): A+=[[x,y,1,0,0,0,-u*x,-u*y],[0,0,0,x,y,1,-v*x,-v*y]]; b+=[u,v]
    return np.append(np.linalg.solve(np.array(A,float),np.array(b,float)),1).reshape(3,3)
def aspect(q,c):      # true width/height of a rectangle seen as quad q (TL TR BR BL), camera axis at c
    H=homog([(0,0),(1,0),(1,1),(0,1)],[(x-c[0],y-c[1]) for x,y in q]); a,b=H[:,0],H[:,1]
    f2=-(a[0]*b[0]+a[1]*b[1])/(a[2]*b[2]); n=lambda v:(v[0]**2+v[1]**2)/f2+v[2]**2
    return (n(a)/n(b))**.5, f2**.5 if f2>0 else None
def poly(size,q,ss=4):
    x0=int(min(p[0] for p in q))-4; y0=int(min(p[1] for p in q))-4; x1=int(max(p[0] for p in q))+5; y1=int(max(p[1] for p in q))+5
    m=Image.new('L',((x1-x0)*ss,(y1-y0)*ss)); ImageDraw.Draw(m).polygon([((x-x0)*ss,(y-y0)*ss) for x,y in q],fill=255)
    o=Image.new('L',size); o.paste(m.resize((x1-x0,y1-y0),Image.BOX),(x0,y0)); return arr(o)
def patch(P,x,y,r=22): x,y=int(x),int(y); return np.median(P[max(0,y-r):y+r,max(0,x-r):x+r].reshape(-1,3),0)
R={}
def T(off,s,pts): return [(off[0]+x*s,off[1]+y*s) for x,y in pts]
R['bright']=dict(photo='27',quad=T((2550,500),1.5,[(111,267),(865,115),(870,904),(118,867)]),crop=(0,123,4400),gain=1.05,soft=1.1,far=60,widen=1.0)
def make(name):
    r=R[name]; im=Image.open(f"{SP}un/b/{r['photo']}.jpg").convert('RGB')
    if r.get('mirror'): im=im.transpose(Image.FLIP_LEFT_RIGHT)
    W,H=im.size; P=lin(arr(im)); bare=P.copy(); side=None
    if 'back' in r:
        x0,y0,x1,y1=r['back']; e=r['eye']; b=[(x0,y0),(x1,y0),(x1,y1),(x0,y1)]; q=[(e[0]+(x-e[0])*r['near'],e[1]+(y-e[1])*r['near']) for x,y in b]; side=b
    else: q=r['quad']
    if r.get('widen'):    # the picture that hung here was squarer: carry the left edge along the wall until the shape is the print's
        ar=aspect(q,(W/2,H/2))[0]; Hq=homog([(0,0),(1,0),(1,1),(0,1)],q); u=1-1.4144/ar
        at=lambda a,b:(lambda p:(p[0]/p[2],p[1]/p[2]))(Hq@np.array([a,b,1])); q=[at(u,0),q[1],q[2],at(u,1)]; print('  left edge now',q[0],q[3])
    print(name,'true aspect',aspect(q,(W/2,H/2)),'size',round(q[1][0]-q[0][0]),round(q[3][1]-q[0][1]))
    # light: the wall just outside each side of the picture, blended across it
    f=r['far']; mid=lambda a,b,t:(a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t)
    if name=='boards': S=[patch(bare,x,y,60) for x,y in [(2960,760),(3640,760),(3600,1240),(2960,1240)]]
    else:
        tl,tr,br,bl=q; far2=f*(2.6 if name!='burner' else 1)
        S=[patch(bare,*p) for p in [(tl[0]-f,tl[1]+30),(min(tr[0]+far2,W-14),tr[1]-f*.6 if name!='burner' else tr[1]+30),(min(br[0]+far2,W-14),br[1]-60),(bl[0]-f,bl[1]-60)]]
    print('  light',[[round(float(v),2) for v in srgb(s)] for s in S])
    if r.get('clean'):    # take the old picture and its shadow off the plain wall: fill smoothly from the wall around it
        g,st=r['clean'],8; X0,Y0=int(q[0][0])-g-st,int(q[0][1])-g-st; X1,Y1=min(W,int(q[1][0])+g+st),int(q[2][1])+g+st; X1-=(X1-X0)%st; Y1-=(Y1-Y0)%st
        z=P[Y0:Y1,X0:X1].reshape((Y1-Y0)//st,st,(X1-X0)//st,st,3).mean((1,3)); fixed=np.zeros(z.shape[:2],bool); fixed[0]=fixed[-1]=True; fixed[:,0]=True; keep=z.copy(); z[~fixed]=keep[fixed].mean(0)
        for _ in range(9000): p=np.pad(z,((1,1),(1,1),(0,0)),'edge'); nz=(p[:-2,1:-1]+p[2:,1:-1]+p[1:-1,:-2]+p[1:-1,2:])/4; z=np.where(fixed[...,None],keep,nz)
        big=np.stack([np.asarray(Image.fromarray(z[...,c].astype(np.float32)).resize((X1-X0,Y1-Y0),Image.BICUBIC)) for c in range(3)],-1); big*=1+np.random.default_rng(5).normal(0,.006,big.shape[:2])[...,None]
        h,w=big.shape[:2]; e=np.minimum(np.minimum(np.arange(h),np.arange(h)[::-1])[:,None],np.arange(w)[None]); m=np.clip((e-st/2)/24,0,1)[...,None]; P[Y0:Y1,X0:X1]=P[Y0:Y1,X0:X1]*(1-m)+big*m
    if r.get('shadow'):
        k=np.ones((H,W),np.float32)
        for dx,dy,s,d in r['shadow']: k*=1-d*blur(poly((W,H),[(x+dx,y+dy) for x,y in (side or q)]),s)
        P=P*k[...,None]
    if r.get('extend'):   # the taller canvas needs its side shadow carried up: repeat it from just below the old corner
        n=int(r['extend']+44); x=int(q[1][0])-6; y=int(q[1][1])-4; w=170; src=P[y+n:y+n+24,x:x+w].mean(0); wall=P[y+n:y+n+24,x+w:x+w+30].mean((0,1)); ratio=(src/wall)[None]
        rows=np.stack([P[max(0,k-12):k+12,x+w:x+w+30].mean((0,1)) for k in range(y,y+n)])[:,None]; fade=np.clip((np.arange(n)-4)/34,0,1)[:,None,None]; fade=fade*fade*(3-2*fade)
        new=rows*(1-(1-ratio)*fade); m=np.ones((n,w),np.float32); m[:, -30:]=np.linspace(1,0,30); m[-20:]*=np.linspace(1,0,20)[:,None]; m[:10]*=np.linspace(0,1,10)[:,None]
        P[y:y+n,x:x+w]=P[y:y+n,x:x+w]*(1-m[...,None])+new*m[...,None]
    pr=Image.open(SP+'comp/print.jpg').convert('RGB'); pw,ph=pr.size
    if side:              # the wrapped edges between the wall and the front
        edge=poly((W,H),[side[0],side[1],side[2],side[3]]); col=S[3]*.10; P=P*(1-edge[...,None])+col*edge[...,None]
        A=poly((W,H),[side[0],q[0],q[3],side[3]]); col=S[0]*.17; P=P*(1-A[...,None])+col*A[...,None]
    k=max(1,int(pw/(q[1][0]-q[0][0])*1.0)); M=homog(q,[(0,0),(pw,0),(pw,ph),(0,ph)])
    x0,y0=int(min(q[0][0],q[3][0]))-6,int(min(q[0][1],q[1][1]))-6; x1,y1=int(max(q[1][0],q[2][0]))+7,int(max(q[2][1],q[3][1]))+7; ss=3
    A=M@np.array([[1/ss,0,x0],[0,1/ss,y0],[0,0,1]]); A/=A[2,2]
    pad=pr; t=pad.transform(((x1-x0)*ss,(y1-y0)*ss),Image.PERSPECTIVE,A.flatten()[:8],Image.BICUBIC).resize((x1-x0,y1-y0),Image.BOX).filter(ImageFilter.GaussianBlur(r['soft']))
    yy,xx=np.mgrid[y0:y1,x0:x1]; d=M[2,0]*xx+M[2,1]*yy+M[2,2]; u=np.clip((M[0,0]*xx+M[0,1]*yy+M[0,2])/d/pw,0,1)[...,None]; v=np.clip((M[1,0]*xx+M[1,1]*yy+M[1,2])/d/ph,0,1)[...,None]
    L=(S[0]*(1-u)+S[1]*u)*(1-v)+(S[3]*(1-u)+S[2]*u)*v
    rng=np.random.default_rng(3); flat=bare[int(q[0][1])-150:int(q[0][1])-60,int(q[0][0])+200:int(q[0][0])+420] if name!='boards' else bare[700:770,3000:3200]
    g=srgb(flat).mean(2); g=g-blur(g,3); amp=min(float(np.std(g))*.6,{'boards':.010}.get(name,1)); print('  grain',round(amp*255,2))
    n=np.asarray(Image.fromarray((np.clip(.5+rng.normal(0,.12,xx.shape),0,1)*255).astype('uint8')).filter(ImageFilter.GaussianBlur(.7)),dtype=np.float32)/255-.5; n*=amp/max(1e-6,n.std())
    out=lin(arr(t))*.93*L/.80*r['gain']+.011*L
    rim=np.minimum(np.minimum(u,1-u)*(x1-x0),np.minimum(v,1-v)*(y1-y0)); out*=1-.28*np.exp(-rim/1.6)
    out=lin(np.clip(srgb(out)+n[...,None],0,1))
    a=blur(poly((W,H),q),.8)[y0:y1,x0:x1,None]
    if r.get('plant'):    # whatever is much darker than the wall in this patch stands in front of the canvas
        bx0,by0,bx1,by1=r['plant']; w=srgb(bare).mean(2)[y0:y1,x0:x1]; ref=float(srgb(S[2]).mean()); m=np.clip((ref*.80-w)/(ref*.28),0,1); m*=((xx>bx0)&(yy>by0)&(xx<bx1)&(yy<by1)); front=m[...,None]
    P[y0:y1,x0:x1]=P[y0:y1,x0:x1]*(1-a)+out*a
    if r.get('plant'): P[y0:y1,x0:x1]=P[y0:y1,x0:x1]*(1-front)+bare[y0:y1,x0:x1]*front
    full=Image.fromarray((np.clip(srgb(P),0,1)*255+.5).astype('uint8')); full.save(f'{SP}comp/{name}-full.jpg',quality=94)
    cx,cy,cw=r['crop']; ch=cw*1080/1920; s=1920/cw; full.crop((cx,cy,int(cx+cw),int(cy+ch))).resize((1920,1080),Image.LANCZOS).save(f'{SP}comp/{name}.jpg',quality=94)
    print('  on screen x %d-%d y %d-%d'%((min(p[0] for p in q)-cx)*s,(max(p[0] for p in q)-cx)*s,(min(p[1] for p in q)-cy)*s,(max(p[1] for p in q)-cy)*s))
    full.crop((x0-150,y0-150,min(W,x1+150),y1+190)).resize((1000,int(1000*(y1-y0+340)/(min(W,x1+150)-x0+150)))).save(f'{SP}comp/{name}-near.jpg',quality=92)
if __name__=="__main__":
    for n in sys.argv[1:]: make(n)

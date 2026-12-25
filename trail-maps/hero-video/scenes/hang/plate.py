# plate.py : takes the finished canvas (with its real side edge and shadow) off the wall in the bright room, and rehangs it along
# the same wall, a little smaller and to the right, once for wide screens and once for phones
import sys, json, numpy as np
from PIL import Image, ImageFilter
import hang as K
lin,srgb,arr,blur,poly,homog=K.lin,K.srgb,K.arr,K.blur,K.poly,K.homog
im=Image.open(K.SP+'comp/bright-full.jpg').convert('RGB'); W,H=im.size; P=lin(arr(im))
Hw=homog([(0,0),(1,0),(1,1),(0,1)],K.R['bright']['quad']); at=lambda u,v:(lambda p:(float(p[0]/p[2]),float(p[1]/p[2])))(Hw@np.array([u,v,1.]))
U0=1-1.4144/K.aspect(K.R['bright']['quad'],(W/2,H/2))[0]
# 1. the bare wall: everything inside this outline (canvas, side, shadow) is filled smoothly from around it
out=[at(U0-.035,-.05),at(1.115,-.05),at(1.115,1.022),at(U0-.035,1.022)]
st=6; X0,Y0=int(min(p[0] for p in out))-60,int(min(p[1] for p in out))-60; X1,Y1=int(out[1][0])+60,int(out[2][1])+40; X1-=(X1-X0)%st; Y1-=(Y1-Y0)%st
M=poly((W,H),out)[Y0:Y1,X0:X1]; h,w=(Y1-Y0)//st,(X1-X0)//st; box=lambda a:a.reshape(h,st,w,st,-1).mean((1,3))
hole=box(M[...,None])[...,0]>0; z=box(P[Y0:Y1,X0:X1]); z=np.stack([np.asarray(Image.fromarray(z[...,c].astype(np.float32)).filter(ImageFilter.GaussianBlur(0))) for c in range(3)],-1); keep=z.copy(); z[hole]=z[~hole].mean(0)
def solve(z,hole,keep,n):
    for _ in range(n): p=np.pad(z,((1,1),(1,1),(0,0)),'edge'); z=np.where(hole[...,None],(p[:-2,1:-1]+p[2:,1:-1]+p[1:-1,:-2]+p[1:-1,2:])/4,keep)
    return z
c4=lambda a:a[:h//4*4,:w//4*4].reshape(h//4,4,w//4,4,-1).mean((1,3)); hc=c4(hole[...,None].astype(float))[...,0]>0; cz=c4(z); cz=solve(cz,hc,cz.copy(),4000)   # coarse first, so the fine pass starts close
up=np.stack([np.asarray(Image.fromarray(cz[...,c].astype(np.float32)).resize((w,h),Image.BICUBIC)) for c in range(3)],-1); z=solve(np.where(hole[...,None],up,keep),hole,keep,1500)
big=np.stack([np.asarray(Image.fromarray(z[...,c].astype(np.float32)).resize((X1-X0,Y1-Y0),Image.BICUBIC)) for c in range(3)],-1)
# the wall's own grain, taken from plain wall above the canvas
g=srgb(P[330:480,3300:3700]); g=g-np.stack([blur(g[...,c],4) for c in range(3)],-1); gy,gx=np.mgrid[0:Y1-Y0,0:X1-X0]; tri=lambda i,n:np.abs((i%(2*n))-n+.5).astype(int)
grain=g[tri(gy,150)%150,tri(gx,400)%400]; big=lin(np.clip(srgb(big)+grain,0,1))
m=blur(M,3)[...,None]; bare=P.copy(); bare[Y0:Y1,X0:X1]=P[Y0:Y1,X0:X1]*(1-m)+big*m
smooth=np.stack([np.asarray(Image.fromarray(z[...,c].astype(np.float32)).resize((X1-X0,Y1-Y0),Image.BICUBIC)) for c in range(3)],-1)
ratio=np.ones_like(P); ratio[Y0:Y1,X0:X1]=1+(P[Y0:Y1,X0:X1]/np.maximum(smooth,1e-3)-1)*m
Image.fromarray((np.clip(srgb(bare),0,1)*255).astype('uint8')).save(K.SP+'comp/bare.jpg',quality=94)
# the widened part has no lower or upper edge of its own: borrow it, mirrored along the wall, from the part that does
Hi=np.linalg.inv(Hw); yy,xx=np.mgrid[Y0:Y1,X0:X1]; d=Hi[2,0]*xx+Hi[2,1]*yy+Hi[2,2]; uu=(Hi[0,0]*xx+Hi[0,1]*yy+Hi[0,2])/d; vv=(Hi[1,0]*xx+Hi[1,1]*yy+Hi[1,2])/d
for lo,hi in [(1.0005,1.03),(-.05,-.0005)]:
    sel=(uu<.35)&(uu>U0)&(vv>lo)&(vv<hi); su=.35+(.35-uu[sel])*.6; sv=vv[sel]; D=Hw[2,0]*su+Hw[2,1]*sv+Hw[2,2]; sx=(Hw[0,0]*su+Hw[0,1]*sv+Hw[0,2])/D; sy=(Hw[1,0]*su+Hw[1,1]*sv+Hw[1,2])/D
    ratio[Y0:Y1,X0:X1][sel]=ratio[sy.round().astype(int),sx.round().astype(int)]
# nothing hangs lower than the soft shadow just under the canvas
fade=np.clip((1.022-vv)/.014,0,1)[...,None]; ratio[Y0:Y1,X0:X1]=1+(ratio[Y0:Y1,X0:X1]-1)*fade
ri=[Image.fromarray(ratio[...,c].astype(np.float32)) for c in range(3)]
def hangit(name,size,right,bottom,s,cx,cy,vw,vh):
    # wall coordinates: the old picture is 0..1; the canvas spans U0..1 across and 0..1 down
    f=lambda u,v:(right+(u-1)*size,bottom+(v-1)*size); q=[at(*f(u,v)) for u,v in [(U0,0),(1,0),(1,1),(U0,1)]]; o=[at(*f(u,v)) for u,v in [(U0-.03,-.045),(1.11,-.045),(1.11,1.02),(U0-.03,1.02)]]
    src=[at(u,v) for u,v in [(U0,0),(1,0),(1,1),(U0,1)]]; B=homog(q,src); B/=B[2,2]
    x0,y0,x1,y1=[int(v) for v in (min(p[0] for p in o)-8,min(p[1] for p in o)-8,max(p[0] for p in o)+8,max(p[1] for p in o)+8)]
    A=B@np.array([[1,0,x0],[0,1,y0],[0,0,1.]]); A/=A[2,2]
    r=np.stack([np.asarray(c.transform((x1-x0,y1-y0),Image.PERSPECTIVE,A.flatten()[:8],Image.BICUBIC)) for c in ri],-1); a=blur(poly((W,H),o),3)[y0:y1,x0:x1,None]
    R=bare.copy(); R[y0:y1,x0:x1]*=1+(np.clip(r,0,2)-1)*a
    full=Image.fromarray((np.clip(srgb(R),0,1)*255+.5).astype('uint8')); full.save(f'{K.SP}comp/home-{name}.jpg',quality=92)
    full.crop((round(cx),round(cy),round(cx+vw/s),round(cy+vh/s))).resize((vw,vh),Image.LANCZOS).save(f'{K.SP}comp/fit-{name}.jpg',quality=93)
    sc=[((x-cx)*s,(y-cy)*s) for x,y in q]; xs,ys=[p[0] for p in sc],[p[1] for p in sc]
    print(name,'quad',[[round(v,1) for v in p] for p in q],'\n  on screen x %d-%d y %d-%d; with shadow to x %d y %d; crop bottom %d right %d'%(min(xs),max(xs),min(ys),max(ys),(at(*f(1.10,1))[0]-cx)*s,(at(*f(1,1.02))[1]-cy)*s,cy+vh/s,cx+vw/s))
w=json.loads(sys.argv[1]); t=json.loads(sys.argv[2])
hangit('wide',*w,1920,1080); hangit('tall',*t,900,1500)

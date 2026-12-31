"""五幅题图共用一套月色、星轨、金箔山水与层峦。"""
from PIL import Image, ImageDraw, ImageFilter
import numpy as np, random, math, pathlib
base = pathlib.Path(__file__).resolve().parents[1] / 'art'
S=4
W,H=400*S,232*S
X,Y=np.meshgrid(np.arange(W)/S,np.arange(H)/S)
def noise(w,h):
    return np.asarray(Image.fromarray(np.random.normal(size=(h,w)).astype('float32')).resize((W,H),3))
def rgb(a):
    return np.array(a,dtype=float)
def paint(i):
    np.random.seed(i+83)
    r=random.Random(51+i)
    def blend(mask,c):
        nonlocal img
        t=np.clip(mask,0,1)[:,:,None]
        img=img*(1-t)+t*c
    mx,my=290,105
    rad=[41,30,41,34,32][i]
    d=np.hypot(X-mx,Y-my)
    img=np.zeros((H,W,3))+rgb([8,14,29])
    sky=noise(4,5)*.4+noise(14,8)*.25+noise(32,20)*.11+noise(84,40)*.05
    mist=noise(5,23)*.2+noise(18,57)*.11+noise(60,176)*.06
    tint=[[53,83,127],[67,65,125],[36,89,103],[49,69,129],[90,59,99]][i]
    blend(np.exp(-d*d/24500)*(.88+sky*.26),rgb(tint))
    blend(np.exp(-((Y-150)/44)**2-((X-275)/156)**2)*(.78+mist*.44),[171,147,132])
    blend(np.exp(-(d/(rad*1.42))**2)*.78,[255,196,119])
    blend(np.exp(-((d-rad)/8)**2)*.27,[255,207,137])
    face=noise(6,8)*.19+noise(21,31)*.12+noise(61,63)*.07+noise(180,171)*.06+noise(W,H)*.04
    def moon(x,y,radius,kind):
        m=np.hypot(X-x,Y-y)
        body=np.clip(.35+face+(Y-y)/radius*.44,0,1)[:,:,None]
        col=rgb([255,242,201])*(1-body)+rgb([223,156,74])*body
        if kind==3:
            col=col*np.clip(1-((X-x)*.8+(Y-y)*.6)/radius,.25,1)[:,:,None]
        if kind==1:
            col=np.where((np.hypot(X-x-9,Y-y+5)<radius-.6)[:,:,None],rgb([41,47,92]),col)
        blend(np.clip((radius-m)*S,0,1),col)
        blend(np.clip(1-np.abs(m-radius)*2,0,1),[255,224,160])
    if i==4:
        moon(mx-19,my-1,32,0)
        moon(mx+21,my+1,26,1)
    elif i!=1:moon(mx,my,rad,i)
    else:moon(mx+9,my+2,28,1)
    def canvas():
        a=Image.fromarray(np.uint8(np.clip(img,0,255)))
        return a,ImageDraw.Draw(a,'RGBA')
    a,g=canvas()
    def pts(pp): return [(round(x*S),round(y*S)) for x,y in pp]
    def line(pp,c,w=.35): g.line(pts(pp),fill=c,width=max(1,round(w*S)))
    def dot(x,y,r,c):g.ellipse([int((x-r)*S),int((y-r)*S),int((x+r)*S),int((y+r)*S)],c)
    def star(x,y,size):
        for k in range(5,0,-1):dot(x,y,size*k*.43,(255,197,108,9))
        g.polygon(pts([(x,y-size),(x+.15*size,y-.14*size),(x+.78*size,y),(x+.14*size,y+.14*size),(x,y+size),(x-.14*size,y+.14*size),(x-.78*size,y),(x-.14*size,y-.14*size)]),(255,236,181,239))
    gold=(251,215,149)
    for _ in range(280):
        x,y=r.uniform(1,400),r.uniform(0,156)
        if math.hypot(x-mx,y-my)>rad+2:dot(x,y,r.uniform(.08,.55),gold+(r.randint(60,215),))
    for j in range(9):
        x,y=r.uniform(122,399),r.uniform(22,116)
        if math.hypot(x-mx,y-my)>rad+3:star(x,y,r.uniform(1.4,3.5))
    def polar(angle,rad):
        t=math.radians(angle)
        return (mx+math.cos(t)*rad,my+math.sin(t)*rad)
    for rr,opacity in [(54,133),(59,78),(77,120),(80,55),(110,51)]:
        g.ellipse([*pts([(mx-rr,my-rr)])[0],*pts([(mx+rr,my+rr)])[0]],outline=gold+(opacity,),width=1)
    for j in range(120):
        line([polar(j*3,77),polar(j*3,73 if j%5==0 else 75.5)],gold+((180 if j%5==0 else 95),))
    for deg in [205,245,270,338,4,42]:
        star(*polar(deg,77),4 if deg!=270 else 6)
    for deg in [197,220,255,288,337,30]:
        dot(*polar(deg,54),.88,gold+(240,))
    if i==2:
        for j,tri in enumerate(['111','011','101','001','000','100','010','110']):
            for n,b in enumerate(tri):
                for l,u in ([(-6,6)] if b=='1' else [(-6,-1.2),(1.2,6)]):
                    line([polar(j*45+l,63+n*3),polar(j*45+u,63+n*3)],gold+(235,),1.4)
    else:
        for rr,ry,angle in ([(114,19,-.34),(108,17,-.34),(85,14,-.34)] if i==3 else [(155,33,-.31),(158,34,-.31)]):
            prev=None
            for t in np.linspace(0,math.pi*2,500):
                x=rr*math.cos(t);y=ry*math.sin(t)
                pt=(mx+x*math.cos(angle)-y*math.sin(angle),my+x*math.sin(angle)+y*math.cos(angle))
                if prev and (math.hypot(x,y)>rad or y>=0):line([prev,pt],gold+((210 if i==3 else 108),),1 if i==3 and rr==108 else .33)
                prev=pt
    if i==1:
        pp=[(172,49),(191,50),(205,66),(223,70),(235,96),(257,89),(249,62),(223,70)]
        line(pp,gold+(190,),.6)
        for x,y in pp[:-1]:star(x,y,4)
    if i==0:
        for x,y,k in [(200,100,1),(217,91,.73),(223,101,.49),(188,108,.48)]:
            g.polygon(pts([(x+8*k,y-4*k),(x+3*k,y-3*k),(x,y),(x-3*k,y-2*k),(x-9*k,y-2*k),(x-4*k,y-k),(x,y+1.5*k),(x+4*k,y-2*k)]),gold+(239,))
    img=np.asarray(a,dtype=float)
    blend((.13+mist*.33)*np.exp(-((Y-133)/15)**2),[250,215,160])
    # 以多尺度山脊和坡向纹理绘出远近层次
    for n,colour in enumerate([(100,109,134),(57,82,117),(33,59,91),(19,40,72),(11,24,47),(8,15,30)]):
        t=np.arange(W)
        f=np.zeros(W)
        for m in [10,25,47,115,265,590,1210]:
            f+=np.interp(t,np.linspace(0,W,m),np.random.normal(size=m))*12*(10/m)**.72
        f*=.54+np.abs(t/S-mx)/193
        ridge=152+9*n+f- np.minimum(30,abs(t/S-mx)*.24)
        if n==3:ridge-=29*np.exp(-((t/S-366)/31)**2)
        if n==4:ridge-=19*np.exp(-((t/S-125)/48)**2)
        h=Y-ridge
        slope=np.gradient(ridge)*S
        ink=(noise(130,17)*.4+noise(245,32)*.26+noise(448,78)*.17)
        side=(np.clip(-slope*np.sign(t/S-mx),0,2)+ink)*np.exp(-np.maximum(0,h)/10)
        blend(h>=0,rgb(colour)+(side*8+mist*10)[:,:,None])
        blend((h>=0)*np.exp(-np.maximum(0,h)/1.4)*np.clip(.45+side*.33+ink,0,1)*(.37 if n<4 else .65),[240,186,103])
        blend((h>0)*(h<.36)*np.clip(.6+ink,0,1),[255,219,153])
        if n==2:
            blend((Y>=168)*np.exp(-((X-288)/70)**2),[93,112,139])
            blend((Y>=168)*np.exp(-((X-290)/(7+(Y-168)*.85))**2)*np.clip(noise(49,440)+.45,0,1),[250,198,128])
        if n in [3,4]:
            a,g=canvas()
            for _ in range(470):
                x=r.randrange(W)
                y=ridge[x]; x/=S
                if abs(x-285)<38:continue
                k=r.uniform(.55,4.5)
                line([(x,y+.5),(x,y-k)],colour+(220,),.6)
                for k2 in [.45,.75]:
                    line([(x-k*k2*.34,y-k*k2+.6),(x,y-k*k2),(x+k*k2*.34,y-k*k2+.6)],colour+(215,),.5)
            img=np.asarray(a,dtype=float)
    blend(np.clip((218-X)/165,0,1)*np.clip((180-Y)/43,0,1)*.79,[9,16,32])
    blend(np.clip((Y-185)/43,0,1)**1.25,[9,15,29])
    img+=noise(W,H)[:,:,None]*1.8
    Image.fromarray(np.uint8(np.clip(img,0,255))).resize((1200,696),1).save(base/f'{i}.webp',quality=93)
for k in range(5): paint(k)

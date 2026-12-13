import {useEffect,useRef} from "react";
type Particle={x:number;y:number;phase:number;speed:number;radius:number;dx:number;dy:number;lime:boolean};
/** Decorative Pixie-style dust. It never represents calls, connectivity, or workflow state. */
export function GraphDustCanvas({paused}:{paused:boolean}) {
  const canvas=useRef<HTMLCanvasElement>(null);
  const particles=useRef<Particle[]>([]);
  const clock=useRef(0);
  const dimensions=useRef({width:0,height:0});
  useEffect(()=>{
    const surface=canvas.current,host=surface?.parentElement,context=surface?.getContext("2d");
    if(!surface||!host||!context)return;
    let frame=0,last=0,inView=true,closed=false;
    const pointer={x:-9999,y:-9999};
    const rand=(min:number,max:number)=>min+Math.random()*(max-min);
    function render(time:number) {
      if(!context)return;
      const {width,height}=dimensions.current;
      context.clearRect(0,0,width,height);
      const t=time*.0002;
      for(const particle of particles.current) {
        const x=(particle.x+Math.sin(t*particle.speed+particle.phase)*80+width)%width;
        const y=(particle.y+Math.cos(t*.6+particle.phase)*55+height)%height;
        if(!paused) {
          const distance=Math.hypot(x-pointer.x,y-pointer.y);
          const push=distance>0&&distance<115?(1-distance/115)*30:0;
          const ax=distance>0?(x-pointer.x)/distance:0,ay=distance>0?(y-pointer.y)/distance:0;
          particle.dx+=(ax*push-particle.dx)*.08;
          particle.dy+=(ay*push-particle.dy)*.08;
        }
        const alpha=.24+Math.sin(t*3+particle.phase)*.09;
        context.fillStyle=`rgba(${particle.lime?"157,185,115":"147,161,133"},${alpha})`;
        context.beginPath();context.arc(x+particle.dx,y+particle.dy,particle.radius,0,Math.PI*2);context.fill();
      }
    }
    function resize() {
      if(!surface||!host||!context)return;
      const rect=host.getBoundingClientRect(),width=Math.max(0,rect.width),height=Math.max(0,rect.height),dpr=Math.min(window.devicePixelRatio||1,2);
      if(!width||!height)return;
      surface.width=Math.round(width*dpr);surface.height=Math.round(height*dpr);context.setTransform(dpr,0,0,dpr,0,0);
      if(dimensions.current.width!==width||dimensions.current.height!==height||!particles.current.length) {
        dimensions.current={width,height};
        const count=Math.min(850,Math.max(180,Math.round(width*height/900)));
        particles.current=Array.from({length:count},()=>({x:rand(0,width),y:rand(0,height),phase:rand(0,Math.PI*2),speed:rand(.15,.55),radius:rand(.55,1.3),dx:0,dy:0,lime:Math.random()>.5}));
      }
      render(clock.current);
    }
    function tick(now:number) {
      if(closed||paused||document.hidden||!inView)return;
      if(!last||now-last>=33) { clock.current+=last?Math.min(now-last,80):0;render(clock.current);last=now; }
      frame=requestAnimationFrame(tick);
    }
    function sync() { cancelAnimationFrame(frame);last=0;if(!closed&&!paused&&!document.hidden&&inView)frame=requestAnimationFrame(tick); }
    function move(event:PointerEvent) { const rect=host!.getBoundingClientRect();pointer.x=event.clientX-rect.left;pointer.y=event.clientY-rect.top; }
    function leave() { pointer.x=-9999;pointer.y=-9999; }
    const observer=new ResizeObserver(resize);observer.observe(host);
    const intersection=typeof IntersectionObserver!=="undefined"?new IntersectionObserver(entries=>{inView=entries[0]?.isIntersecting??true;sync();}):undefined;
    intersection?.observe(host);
    host.addEventListener("pointermove",move,{passive:true});host.addEventListener("pointerleave",leave);
    document.addEventListener("visibilitychange",sync);resize();sync();
    return()=>{closed=true;cancelAnimationFrame(frame);observer.disconnect();intersection?.disconnect();host.removeEventListener("pointermove",move);host.removeEventListener("pointerleave",leave);document.removeEventListener("visibilitychange",sync);};
  },[paused]);
  return <canvas className="graph-dust-canvas" ref={canvas} aria-hidden="true"/>;
}

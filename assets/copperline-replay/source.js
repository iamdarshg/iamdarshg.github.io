import * as T from 'three'
import {RoomEnvironment} from 'three/addons/environments/RoomEnvironment.js'
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js'
const $=s=>document.querySelector(s),r=new T.WebGLRenderer({canvas:$('canvas'),alpha:true,antialias:true}),s=new T.Scene(),c=new T.PerspectiveCamera(30,1,.1,300)
const [data,bin,parts]=await Promise.all([fetch('play.json').then(x=>x.json()),fetch('mesh.bin').then(x=>x.arrayBuffer()),new GLTFLoader().loadAsync('parts.glb')])
const N=new Uint32Array(bin,0,1)[0],a=new Int16Array(bin,4,7*N),ps=new Float32Array(3*N),ns=new Float32Array(3*N)
for(let i=0;i<N;i++)for(let j=0;j<3;j++){ps[i*3+j]=a[7*i+j]/500;ns[i*3+j]=a[7*i+j+3]/32000}
const g=new T.BufferGeometry();g.setIndex(new T.BufferAttribute(new Uint32Array(bin.slice(4+14*N)),1));g.setAttribute('position',new T.BufferAttribute(ps,3));g.setAttribute('normal',new T.BufferAttribute(ns,3))
// Surface finish, in board-space millimetres. Fine noise fades before it aliases;
// no extra textures, geometry, or render passes per frame.
function finish(m, scale, strength, roughness){
 m.onBeforeCompile=shader=>{
  shader.vertexShader=shader.vertexShader
   .replace('#include <common>','#include <common>\nvarying vec3 vFinishPosition;')
   .replace('#include <begin_vertex>','#include <begin_vertex>\nvFinishPosition=(modelMatrix*vec4(position,1.0)).xyz;')
  shader.fragmentShader=shader.fragmentShader
   .replace('#include <common>',`#include <common>
varying vec3 vFinishPosition;
float surfaceHash(vec3 p){
 p=fract(p*0.3183099+0.173);p*=17.0;
 return fract(p.x*p.y*p.z*(p.x+p.y+p.z));
}
float surfaceNoise(vec3 p){
 vec3 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
 return mix(mix(mix(surfaceHash(i),surfaceHash(i+vec3(1.0,0.0,0.0)),f.x),
                mix(surfaceHash(i+vec3(0.0,1.0,0.0)),surfaceHash(i+vec3(1.0,1.0,0.0)),f.x),f.y),
            mix(mix(surfaceHash(i+vec3(0.0,0.0,1.0)),surfaceHash(i+vec3(1.0,0.0,1.0)),f.x),
                mix(surfaceHash(i+vec3(0.0,1.0,1.0)),surfaceHash(i+vec3(1.0,1.0,1.0)),f.x),f.y),f.z);
}`)
   .replace('#include <color_fragment>',`#include <color_fragment>
vec3 surfaceP=vFinishPosition*${scale.toFixed(2)};
float finishFade=1.0-smoothstep(0.4,1.4,length(fwidth(surfaceP)));
float finishGrain=(surfaceNoise(surfaceP)-0.5)*finishFade;
float finishTone=surfaceNoise(vFinishPosition*0.31)-0.5;
diffuseColor.rgb*=1.0+${strength.toFixed(3)}*(finishGrain+0.65*finishTone);`)
   .replace('#include <roughnessmap_fragment>',`#include <roughnessmap_fragment>
roughnessFactor=clamp(roughnessFactor+${roughness.toFixed(3)}*(finishGrain+0.45*finishTone),0.14,0.96);`)
 }
 m.customProgramCacheKey=()=>`copperline-finish:${scale}:${strength}:${roughness}`
 return m
}
const mats=[0x88644b,0xcda66d,0xc99348,0xd1e6df,0xc4d3de,0x003446,0x093946,0x092835].map((color,i)=>new T.MeshStandardMaterial({color,side:T.DoubleSide,metalness:i===1||i===2?.52:.12,roughness:i<3?.29:i===5||i===6?.49:.63,transparent:i===5||i===6,opacity:i===5||i===6?.69:1,depthWrite:i!==5&&i!==6}))
mats.forEach((material,i)=>{
 if(i===1||i===2)finish(material,7,.105,.14)       // plated copper/pads
 if(i===5||i===6)finish(material,5,.075,.1) // solder mask, not copper
 if(i===0||i===7)finish(material,4,.13,.16) // substrate edges
})
const studio=new RoomEnvironment(), pmrem=new T.PMREMGenerator(r)
s.environment=pmrem.fromScene(studio,.08).texture;s.environmentIntensity=.38
studio.dispose();pmrem.dispose()
r.toneMapping=T.ACESFilmicToneMapping;r.toneMappingExposure=1.12
data.groups.forEach((end,i)=>{let start=data.groups[i-1]||0;g.addGroup(start,end-start,i)})
const pcb=new T.Group();s.add(pcb);pcb.position.set(-10.5,-.77,-25.5)
const board=new T.Mesh(g,mats);board.receiveShadow=true;pcb.add(board)
parts.scene.scale.setScalar(1000);pcb.add(parts.scene)
const finishes=new WeakSet()
parts.scene.traverse(m=>{
 if(!m.isMesh)return
 m.castShadow=m.receiveShadow=true
 for(const mat of [].concat(m.material)){
  if(!mat.isMeshStandardMaterial||finishes.has(mat))continue
  finishes.add(mat)
  const luma=mat.color.r*.2126+mat.color.g*.7152+mat.color.b*.0722
  // Respect the model's original color/material; dark packages have a soft
  // matte finish, leads/contacts hold a narrower, brighter reflection.
  if(luma<.17){mat.roughness=Math.max(mat.roughness,.58);mat.metalness=Math.min(mat.metalness,.22);finish(mat,5,.13,.17)}
  else {mat.roughness=T.MathUtils.clamp(mat.roughness,.27,.54);finish(mat,7,.07,.10)}
 }
})
const u=parts.scene.getObjectByName('U3'),box=new T.Box3().setFromObject(u),dimensions=box.getSize(new T.Vector3())
console.log('RP2040 fit',JSON.stringify({metres:dimensions,center:box.getCenter(new T.Vector3()),min:box.min,max:box.max}))
r.shadowMap.enabled=true;r.shadowMap.type=T.PCFSoftShadowMap;r.shadowMap.autoUpdate=false;r.shadowMap.needsUpdate=true
const shadowFloor=new T.Mesh(new T.PlaneGeometry(200,200),new T.ShadowMaterial({color:0x06111a,opacity:.34,depthWrite:false}))
shadowFloor.rotation.x=-Math.PI/2;shadowFloor.position.set(0,-1.94,2.9);shadowFloor.receiveShadow=true;s.add(shadowFloor)
s.add(new T.HemisphereLight(0xe6f8ff,0x1d2932,.95))
for(const [color,intensity,x,y,z] of [[0xffe6c4,2.7,-28,29,-26],[0x78d0f0,1.35,32,11,3],[0xf1fafc,.84,0,20,27]]){
 let l=new T.DirectionalLight(color,intensity);l.position.set(x,y,z)
 if(x<0){l.castShadow=true;Object.assign(l.shadow.camera,{left:-32,right:32,top:32,bottom:-32,near:.25,far:100});l.shadow.camera.updateProjectionMatrix();l.shadow.mapSize.set(2048,2048);l.shadow.bias=-.00018;l.shadow.normalBias=.025}
 s.add(l)
}
const V=(x,z,h=1.62)=>new T.Vector3(x,h,z), guides={},routes=[]
for(const [n,[a,b]] of Object.entries(data.opens)){
 const d=new T.Line(new T.BufferGeometry().setFromPoints([V(...a),V(...b)]),new T.LineDashedMaterial({color:0x9edaee,dashSize:.44,gapSize:.23,transparent:true,opacity:.75,depthTest:false,depthWrite:false}));d.computeLineDistances();d.renderOrder=3;pcb.add(d);guides[n]=d
}
const cylinder=new T.CylinderGeometry(1,1,1,12),sphere=new T.SphereGeometry(1,16,12)
function shape(geometry,color,opacity,order){
 let m=new T.Mesh(geometry,new T.MeshBasicMaterial({color,opacity,transparent:true,depthTest:false,depthWrite:false,blending:opacity<1?T.AdditiveBlending:T.NormalBlending}));m.renderOrder=order;pcb.add(m);return m
}
for(const [k,w] of data.waves.entries())for(const [n,ts] of Object.entries(w)){
 let segments=[],length=0,prior
 function part(a,b,width,back){
  let dist=a.distanceTo(b),dir=b.clone().sub(a).normalize(),bars=[shape(cylinder,back?0xff8d2d:0xffd344,1,6),shape(cylinder,0xff9900,.16,5),shape(cylinder,0xff9a10,.04,4)]
  for(let m of bars)m.quaternion.setFromUnitVectors(new T.Vector3(0,1,0),dir)
  segments.push({a,b,width,dist,bars,start:length});length+=dist
 }
 for(let t of ts.filter(t=>'layer'in t)){
  let y=t.layer?-.04:1.59,a=V(t.x1_mm,t.y1_mm,y),b=V(t.x2_mm,t.y2_mm,y)
  if(prior&&prior.y!==a.y){let via=ts.find(v=>v.x_mm===a.x&&v.y_mm===a.z);part(prior,a,via.outer_mm,false)}
  part(a,b,t.width_mm,t.layer);prior=b
 }
 routes.push({k,n,segments,length,tips:[shape(sphere,0xfffee0,1,10),shape(sphere,0xffbb22,.33,9),shape(sphere,0xffa500,.11,8)]})
}
const seek=$('input'),pause=$('#pause'),reset=$('#reset')
const reduceMotion=matchMedia('(prefers-reduced-motion: reduce)')
let t=0,playing=!reduceMotion.matches,prev=performance.now()
reduceMotion.addEventListener('change',()=>{if(reduceMotion.matches){playing=false;draw()}})
function draw(){
 let done=0,phase=Math.min(6,Math.max(0,(t-4)/6)),active=Math.floor(phase)
 for(let {k,n,segments,length,tips} of routes){
  const p=T.MathUtils.clamp((phase-k)*1.14,0,1),amount=length*p
  guides[n].visible=p<1;guides[n].material.opacity=.79-.66*p
  if(p===1)done++
  for(let tip of tips)tip.visible=false
  for(let {a,b,width,dist,bars,start} of segments){
   let f=T.MathUtils.clamp((amount-start)/dist,0,1),end=a.clone().lerp(b,f)
   bars.forEach((m,i)=>{m.visible=f>0;m.position.lerpVectors(a,end,.5);let rad=width*[.5,1.45,3.2][i];m.scale.set(rad,f*dist,rad)})
   if(f>0&&f<1)tips.forEach((m,i)=>{m.visible=true;m.position.copy(end);m.scale.setScalar([.17,.33,.63][i])})
  }
 }
 let wide=c.aspect>1.13,angle=(wide?1.54:-.02)+.055*Math.sin(t*.18-.8),theta=.49+.21*Math.sin(t*.17),d=Math.max(wide?87:166,(wide?133:65)/c.aspect)*(1-.075*Math.sin(t*Math.PI/44))
 c.position.set(d*Math.sin(theta)*Math.sin(angle),d*Math.cos(theta),d*Math.sin(theta)*Math.cos(angle));c.up.set(Math.sin(angle),0,-Math.cos(angle));c.position.z+=2.9;c.lookAt(0,0,2.9);r.render(s,c)
 $('strong').textContent=String(20-done).padStart(2,'0');$('output').textContent=t<4?'20 open connections':active===6?'12 routed · 8 remain':(active+1)+' / 6   '+Object.keys(data.waves[active]).map(n=>n.slice(1)).join(' + ')
 seek.value=t;pause.textContent=playing?'Pause':'Play'
}
function resize(){r.setPixelRatio(Math.min(devicePixelRatio,2));r.setSize(innerWidth,innerHeight,false);c.aspect=innerWidth/innerHeight;c.updateProjectionMatrix();draw()}
addEventListener('resize',resize);resize()
seek.oninput=()=>{t=+seek.value;playing=false;draw()};pause.onclick=()=>{if(t>=44)t=0;playing=!playing;draw()};reset.onclick=()=>{t=0;playing=!reduceMotion.matches;draw()}
function tick(now){if(playing&&!document.hidden){t=Math.min(44,t+Math.min(.45,(now-prev)/1000));if(t===44)playing=false;draw()}prev=now;requestAnimationFrame(tick)}requestAnimationFrame(tick)

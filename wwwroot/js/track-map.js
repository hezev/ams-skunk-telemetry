// R115: SVG from third parties (GitHub maps, iRacing CDN) is never inserted as HTML. Only drawing
// elements and presentation attributes survive; scripts, foreignObject, images, links, event
// handlers and external references are dropped, and the clean nodes are imported as DOM nodes.
const AMS_SVG_ALLOWED=new Set(["svg","g","path","polyline","polygon","line","circle","ellipse","rect","defs","symbol","use","title","desc","lineargradient","radialgradient","stop","clippath","mask","pattern","text","tspan","marker"]);
// <style> in inline SVG would apply to the whole portal, so simple ".class{prop:value}" rules from the
// source document are copied onto matching elements as presentation attributes and the <style> is dropped.
const AMS_SVG_STYLE_PROPS=new Set(["fill","stroke","stroke-width","stroke-linecap","stroke-linejoin","stroke-miterlimit","stroke-dasharray","stroke-dashoffset","opacity","fill-opacity","stroke-opacity","fill-rule","font-family","font-size","font-weight","text-anchor"]);
function amsInlineSvgStyles(root){
  if(!root?.querySelectorAll)return;
  for(const style of [...root.querySelectorAll("style")]){
    const css=String(style.textContent||"").replace(/\/\*[\s\S]*?\*\//g,"");
    for(const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)){
      const selectors=m[1].split(",").map(x=>x.trim());
      if(!selectors.every(x=>/^\.[A-Za-z_][\w-]*$/.test(x)))continue;
      const decls=m[2].split(";").map(d=>d.split(":")).filter(d=>d.length===2)
        .map(([k,v])=>[k.trim().toLowerCase(),v.trim()])
        .filter(([k,v])=>AMS_SVG_STYLE_PROPS.has(k)&&/^[#\w.%,\s()'"-]{1,80}$/.test(v)&&!/url\s*\(/i.test(v));
      for(const sel of selectors)
        for(const el of root.querySelectorAll("[class]"))
          if(el.classList.contains(sel.slice(1)))
            for(const [k,v] of decls)if(!el.hasAttribute(k))el.setAttribute(k,v);
    }
    style.remove();
  }
}
function amsSafeSvgNodes(src){
  amsInlineSvgStyles(src?.ownerDocument?.documentElement||src);
  const walk=node=>{
    for(const child of [...node.children]){
      if(!AMS_SVG_ALLOWED.has(child.localName.toLowerCase())){child.remove();continue;}
      for(const attr of [...child.attributes]){
        const name=attr.name.toLowerCase(),value=String(attr.value||"");
        const external=/url\(\s*['"]?(?!#)/i.test(value)||/javascript:|data:(?!image\/(png|jpeg|gif|webp))/i.test(value);
        if(name.startsWith("on")||((name==="href"||name==="xlink:href")&&!value.startsWith("#"))||external)child.removeAttribute(attr.name);
      }
      walk(child);
    }
  };
  walk(src);
  return [...src.childNodes].filter(n=>n.nodeType===1||n.nodeType===3).map(n=>document.importNode(n,true));
}
window.AMSTrack = {
  phase:0,
  progress:0,
  index:null,
  raceStudioManifest:null,
  activeEntry:null,
  officialCorners:null,
  activePath:null,
  centerline:[],
  elevationProfile:null, // 3D-only: track altitude aligned to validated GPS centerline, never used by 2D
  reference:null,
  trajectoryCompare:null,
  focusedCompare:null,
  focusedCompareZoom:4,
  aerial:null,       // R105: local aerial-style map (OpenStreetMap) for the loaded track, or null
  aerialIndex:null,
  aerialShown:false, // whether the last aerialMarkup() emitted the image (base strokes hide only then)
  sectorStarts:null, // R105: simulator sector starts (LapDistPct), e.g. iRacing SplitTimeInfo; never estimated
  gpsProjection:null,
  yawOffset:0,
  artworkCalibration:null,
  artworkGeometryCache:new Map(),

  createContext(name){
    const holder=document.createElement('div');
    holder.setAttribute('aria-hidden','true');
    holder.style.cssText='position:absolute;left:-10000px;width:1920px;height:1080px;pointer-events:none';
    const hostId=name+'TrackMotionSvg',stackId=name+'TrackVectorStack';
    holder.innerHTML='<div id="'+stackId+'"><svg id="'+hostId+'" viewBox="0 0 1000 600"></svg></div>';
    document.body.appendChild(holder);
    return Object.assign(Object.create(this),{contextName:name,hostId,stackId,background:true,
      centerline:[],reference:null,activePath:null,activeEntry:null,officialCorners:null,
      elevationProfile:null,gpsProjection:null,artworkCalibration:null,loadedMap:null,
      trajectoryCompare:null,focusedCompare:null,loadQueue:null,progress:0,aerial:null,sectorStarts:null});
  },

  // Background contexts (engineer, replay, live) must not overwrite the visible map source label.
  statusNode(){return this.background?null:document.getElementById("trackSource");},

  async getAerialIndex(){
    if(this.aerialIndex)return this.aerialIndex;
    try{
      const res=await fetch("media/tracks/aerial-index.json?v=r106",{cache:"no-cache"});
      const data=res.ok?await res.json():null;
      this.aerialIndex=Array.isArray(data?.tracks)?data.tracks:[];
    }catch{this.aerialIndex=[];}
    return this.aerialIndex;
  },

  // R105: an aerial map is used only when the venue name matches, the layout is not excluded
  // and (when known) the lap length agrees within 4%. Otherwise the existing map sources apply.
  async resolveAerial(identity,estimatedLength=null){
    const list=await this.getAerialIndex();
    if(!list.length)return null;
    const meta=identity?.metadata||{};
    const name=" "+this.normalize([identity?.trackName,meta.TrackName,meta.TrackDisplayName].filter(Boolean).join(" "))+" ";
    const layout=" "+this.normalize([identity?.configHint,meta.TrackConfigName].filter(Boolean).join(" "))+" ";
    const est=Number(estimatedLength),hasLen=Number.isFinite(est)&&est>0;
    const usable=t=>Array.isArray(t?.reference?.gps_points)&&t.reference.gps_points.length>=3&&!!t.bounds&&Number(t.lengthM)>0;
    const lengthOk=(t,slack=0)=>hasLen?Math.abs(est-t.lengthM)/t.lengthM<=(Number(t.lengthTolerance)||.04)+slack:!t.requireLength;
    // An exact simulator TrackID identifies the layout; the length only has to be plausible.
    const trackId=String(identity?.trackId||meta.TrackID||"").trim();
    if(trackId){
      const exact=list.find(t=>(t?.trackIds||[]).map(String).includes(trackId));
      if(exact)return usable(exact)&&(!hasLen||lengthOk(exact,.02))?exact:null;
    }
    for(const t of list){
      if(!usable(t))continue;
      if(!(t.aliases||[]).some(a=>name.includes(" "+this.normalize(a)+" ")))continue;
      if((t.excludeLayouts||[]).some(w=>(name+layout).includes(" "+this.normalize(w)+" ")))continue;
      // Multi-layout venues may name the layout the map shows; without that layout word there is no map.
      if((t.requireLayout||[]).length&&!t.requireLayout.some(w=>layout.includes(" "+this.normalize(w)+" ")))continue;
      // Venues with several layouts need a known, matching lap length; otherwise keep the existing map.
      if(!lengthOk(t))continue;
      return t;
    }
    return null;
  },

  // Simulator sector starts as LapDistPct, from the lap metadata (iRacing SplitTimeInfo). Never estimated.
  readSectorStarts(telemetry){
    const raw=this.telemetryMetadata(telemetry)?.SectorStartPcts;
    if(typeof raw!=="string"||!raw.trim())return null;
    const list=raw.split(",").map(Number).filter(v=>Number.isFinite(v)&&v>0&&v<1).sort((a,b)=>a-b);
    return list.length?list:null;
  },

  // The bundled image must actually load; otherwise the existing map sources are used.
  aerialImageReady(url){
    if(typeof Image!=="function")return Promise.resolve(true);
    return new Promise(resolve=>{
      const img=new Image(),done=ok=>{clearTimeout(timer);resolve(ok);};
      const timer=setTimeout(()=>done(false),5000);
      img.onload=()=>done(true); // load = decodable; SVGs without intrinsic size may report naturalWidth 0
      img.onerror=()=>done(false);img.src=url;
    });
  },

  drawAerial(t,sectors=null){
    if(!this.drawGpsReference(t.reference))return false;
    this.aerial=t;this.sectorStarts=sectors;
    this.reference.source=!t.noOsm?"Mapa aéreo AMS · OpenStreetMap":"Mapa aéreo AMS · voltas reais";
    this.reference.name=[t.title,t.layout].filter(Boolean).join(" · ");
    if(!(Number(this.reference.lengthM)>0))this.reference.lengthM=Number(t.lengthM)||null;
    const corners=(t.corners||[]).filter(c=>Number.isFinite(Number(c?.progress))&&Number.isInteger(Number(c?.turn)));
    this.officialCorners=corners.length?corners.map((c,i)=>{
      const p=Number(c.progress),prev=Number(corners[(i+corners.length-1)%corners.length].progress),next=Number(corners[(i+1)%corners.length].progress);
      const before=((p-prev)+1)%1||1,after=((next-p)+1)%1||1,half=Math.min(.018,before*.38,after*.38);
      const metric=this.cornerMetric(p);
      return {index:Number(c.turn),p,sign:metric.sign,direction:metric.sign>0?"Direita":metric.sign<0?"Esquerda":"—",
        entry:Math.max(0,p-half),exit:Math.min(1,p+half),official:true,name:c.name||null,approx:!!c.approx,
        label:"Curva "+c.turn+(c.name?" · "+c.name:"")};
    }).filter(x=>x.exit>x.entry):null;
    this.renderDashboardCompareMap();
    return true;
  },

  // Aerial image + corner badges + simulator sector ends, in the same 1000x600 view units as the centreline.
  // R115 (web): OpenStreetMap data needs a visible credit next to the map (ODbL). The app keeps it in the
  // map status; on the public site a link sits in the corner of each visible map stage.
  osmCredit(svg){
    const host=svg?.parentElement;if(!host)return;
    const position=getComputedStyle(host).position;if(position==='absolute'||position==='fixed')return; // mini maps live inside a credited stage
    const on=!!this.aerialShown&&!!this.aerial&&!this.aerial.noOsm;
    let link=host.querySelector(':scope > a.ams-osm-credit');
    if(on&&!link){
      link=document.createElement('a');link.className='ams-osm-credit';link.href='https://www.openstreetmap.org/copyright';
      link.target='_blank';link.rel='noopener noreferrer';link.textContent='© OpenStreetMap';
      link.title=window.AMSi18n?.getLanguage?.()==='en'?'Map data © OpenStreetMap contributors (ODbL)':'Dados do mapa © contribuidores do OpenStreetMap (ODbL)';
      host.appendChild(link);
    }
    if(link)link.hidden=!on;
    host.classList.toggle('ams-osm-host',on&&position==='static');
  },

  aerialMarkup(options={}){
    const t=this.aerial,proj=this.gpsProjection;
    let html="";this.aerialShown=false;
    if(t&&proj){
      const a=proj.project(t.bounds.north,t.bounds.west),b=proj.project(t.bounds.south,t.bounds.east);
      if([a.x,a.y,b.x,b.y].every(Number.isFinite)&&b.x>a.x&&b.y>a.y){
        html+='<image class="ams-aerial-layer" href="'+t.image+'" x="'+a.x.toFixed(2)+'" y="'+a.y.toFixed(2)+'" width="'+(b.x-a.x).toFixed(2)+
          '" height="'+(b.y-a.y).toFixed(2)+'" preserveAspectRatio="none"></image>';
        this.aerialShown=true;
      }
      if(options.labels!==false){
        html+='<g class="ams-aerial-corners">';
        for(const c of t.corners||[]){
          const p=proj.project(Number(c.lat),Number(c.lon));
          const ox=Number(c.outE)||0,oy=Number(c.outS)||0;
          if(!Number.isFinite(p.x)||!Number.isFinite(p.y))continue;
          const bx=p.x+ox*19,by=p.y+oy*19,esc=s=>String(s).replace(/[&<>"]/g,ch=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[ch]));
          html+='<g class="ams-aerial-corner'+(c.approx?' approx':'')+'"><line x1="'+(p.x+ox*5).toFixed(1)+'" y1="'+(p.y+oy*5).toFixed(1)+'" x2="'+(bx-ox*7).toFixed(1)+'" y2="'+(by-oy*7).toFixed(1)+'"></line>'+
            '<circle cx="'+bx.toFixed(1)+'" cy="'+by.toFixed(1)+'" r="7"></circle><text x="'+bx.toFixed(1)+'" y="'+(by+3.2).toFixed(1)+'" text-anchor="middle">'+Number(c.turn)+'</text>'+
            (c.showName&&c.name?'<text class="name" x="'+(bx+(ox>=0?10:-10)).toFixed(1)+'" y="'+(by+3).toFixed(1)+'" text-anchor="'+(ox>=0?"start":"end")+'">'+esc(c.name)+'</text>':'')+
            '<title>Curva '+Number(c.turn)+(c.name?' · '+esc(c.name):'')+(c.approx?' · posição aproximada':'')+' · OpenStreetMap</title></g>';
        }
        html+='</g>';
      }
    }
    if(options.labels!==false&&this.sectorStarts?.length&&this.centerline.length>2){
      html+='<g class="ams-sector-marks">';
      this.sectorStarts.forEach((s,i)=>{
        const p=this.localPoint(s),q=this.localPoint(s+.002);
        if(!p||!q)return;
        const dx=q.x-p.x,dy=q.y-p.y,len=Math.hypot(dx,dy)||1,nx=-dy/len,ny=dx/len;
        html+='<g><line x1="'+(p.x-nx*11).toFixed(1)+'" y1="'+(p.y-ny*11).toFixed(1)+'" x2="'+(p.x+nx*11).toFixed(1)+'" y2="'+(p.y+ny*11).toFixed(1)+'"></line>'+
          '<text x="'+(p.x+nx*15).toFixed(1)+'" y="'+(p.y+ny*15+3).toFixed(1)+'">FIM S'+(i+1)+'</text><title>Fim do sector '+(i+1)+' · simulador</title></g>';
      });
      html+='</g>';
    }
    return html;
  },

  clearLoadedMap(){
    this.centerline=[];this.loadedMap=null;this.reference=null;this.gpsProjection=null;this.aerial=null;this.sectorStarts=null;
    this.elevationProfile=null;this.artworkCalibration=null;this.activePath=null;
    this.activeEntry=null;this.officialCorners=null;this.yawOffset=0;
    this.focusedCompare=null;this.trajectoryCompare=null;
    const host=this.mapHost();if(host)host.innerHTML='';
    this.mapStack()?.querySelectorAll('img.track-layer').forEach(image=>image.remove());
  },

  mapHost(){return document.getElementById(this.hostId||'trackMotionSvg');},
  mapStack(){return document.getElementById(this.stackId||'trackVectorStack');},

  normalize(value){
    return String(value||"")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g,"")
      .toLowerCase()
      .replace(/&/g," and ")
      .replace(/[^a-z0-9]+/g," ")
      .trim();
  },

  encodePath(path){
    return String(path).split("/").map(encodeURIComponent).join("/");
  },

  collectStrings(obj){
    return Object.values(obj||{})
      .filter(v=>typeof v==="string"&&v.length<500)
      .map(v=>v.trim()).filter(Boolean);
  },

  buildIndex(data){
    const found=[],seen=new Set(),categories=["Road","Oval","Dirt Road","Dirt Oval"];
    const walk=(node,parents=[])=>{
      if(Array.isArray(node)){node.forEach(v=>walk(v,parents));return;}
      if(!node||typeof node!=="object")return;

      const direct=this.collectStrings(node);
      const context=[...parents,...direct].slice(-24);
      let localPath=null,cdnBase=null;

      for(const s of direct){
        const clean=s.replace(/\\/g,"/");
        const category=categories.find(c=>clean.startsWith(c+"/"));
        if(category&&clean.split("/").length>=3){
          localPath=clean.split("/").slice(0,3).join("/");
        }
        if(clean.includes("members-assets.iracing.com/public/track-maps/")){
          const ix=clean.indexOf("https://");
          if(ix>=0){
            cdnBase=clean.slice(ix).split(/[?#]/)[0]
              .replace(/\/(active|background|inactive|pitroad|start-finish|turns)\.svg$/i,"")
              .replace(/\/$/,"");
          }
        }
      }

      if(localPath||cdnBase){
        const key=localPath||cdnBase;
        if(!seen.has(key)){
          seen.add(key);
          const parts=localPath?localPath.split("/"):[];
          found.push({
            localPath,cdnBase,
            category:parts[0]||"",
            family:parts[1]||"",
            config:parts[2]||"",
            // Official iRacing metadata is per layout, never per venue.
            cornersPerLap:Number.isInteger(Number(node.corners_per_lap))&&Number(node.corners_per_lap)>0&&Number(node.corners_per_lap)<100?Number(node.corners_per_lap):null,
            search:this.normalize(context.join(" "))
          });
        }
      }

      const parentContext=context.filter(s=>s.length<120);
      Object.values(node).forEach(v=>{if(v&&typeof v==="object")walk(v,parentContext);});
    };
    walk(data);
    return found;
  },

  aliases(target){
    const n=this.normalize(target),extra=[];
    if(n.includes("algarve")||n.includes("portimao"))extra.push("portimao","algarve");
    if(n.includes("spa"))extra.push("spa francorchamps","spa");
    if(n.includes("nurburgring")||n.includes("nuerburgring"))extra.push("nurburgring","nuerburgring");
    if(n.includes("le mans"))extra.push("lemans");
    return [n,...extra];
  },

  telemetryMetadata(telemetry){
    const samples=Array.isArray(telemetry)?telemetry:[];
    for(let i=0;i<Math.min(samples.length,40);i++){
      const meta=samples[i]?._capture?.metadata;
      if(meta&&typeof meta==="object")return meta;
    }
    return null;
  },

  telemetryTrackIdentity(trackName,configHint,telemetry){
    const meta=this.telemetryMetadata(telemetry)||{};
    const trackId=String(meta.TrackID??meta.trackID??meta.trackId??"").trim();
    const displayName=String(meta.TrackDisplayName||trackName||meta.TrackName||"").trim();
    const hint=[configHint,meta.TrackConfigName,meta.TrackName]
      .map(v=>String(v||"").trim()).filter(Boolean).join(" ");
    return {trackId,trackName:displayName||String(trackName||""),configHint:hint,metadata:meta};
  },

  entryTrackId(entry){
    const match=String(entry?.config||"").match(/^(\d+)-/);
    return match?match[1]:"";
  },

  isExactIracingEntry(trackId,entry){
    const wanted=String(trackId||"").trim();
    return Boolean(wanted&&entry&&this.entryTrackId(entry)===wanted);
  },

  layoutKind(value){
    const n=this.normalize(value);
    if(!n)return "";
    if(/\b(motogp|moto|bike)\b/.test(n))return "bike";
    if(/\broad\b|\broad course\b|\bgrand prix\b|\bgp\b/.test(n))return "road";
    if(/\boval\b/.test(n))return "oval";
    return "";
  },

  hasMultipleLayoutKinds(entry){
    if(!entry?.family||!Array.isArray(this.index))return false;
    const kinds=new Set(
      this.index
        .filter(x=>x?.family===entry.family)
        .map(x=>this.layoutKind(x?.config||""))
        .filter(Boolean)
    );
    return kinds.size>1;
  },

  hasMultipleConfigurations(entry){
    if(!entry?.family||!Array.isArray(this.index))return false;
    return this.index.filter(x=>x?.family===entry.family).length>1;
  },

  raceStudioLayoutCompatible(data,entry,configHint="",estimatedLength=null){
    const requested=this.layoutKind([entry?.config,configHint].filter(Boolean).join(" "));
    const candidate=this.layoutKind([
      data?.full_name,data?.name,data?.short_name
    ].filter(Boolean).join(" "));

    if(requested&&candidate&&candidate!==requested)return false;

    // Keep the old, proven rendering/trajectory engine. Only reject a generic
    // RaceStudio reference when it is clearly a different layout from the
    // exact iRacing TrackID selected above.
    if(this.entryTrackId(entry)&&this.hasMultipleConfigurations(entry)){
      const refLen=Number(data?.track_length_m),estLen=Number(estimatedLength);
      if(Number.isFinite(refLen)&&refLen>0&&Number.isFinite(estLen)&&estLen>0){
        const rel=Math.abs(refLen-estLen)/estLen;
        if(rel>.12)return false;
      }
    }

    if(requested&&!candidate&&this.hasMultipleLayoutKinds(entry))return false;
    return true;
  },

  significantWords(value){
    const stop=new Set(["circuit","racing","raceway","track","international","autodromo","autodrome","motor","motorsport","speedway"]);
    return this.normalize(value).split(" ").filter(w=>w.length>2&&!stop.has(w));
  },

  async getIndex(){
    if(this.index)return this.index;
    const cached=sessionStorage.getItem("ams_track_index_v3");
    if(cached){
      try{this.index=JSON.parse(cached);return this.index;}catch{}
    }
    const res=await fetch(AMS_CONFIG.trackMetadataUrl,{cache:"no-cache"});
    if(!res.ok)throw new Error("Não foi possível carregar o catálogo iRacing.");
    this.index=this.buildIndex(await res.json());
    try{sessionStorage.setItem("ams_track_index_v3",JSON.stringify(this.index));}catch{}
    return this.index;
  },

  async getRaceStudioManifest(){
    if(this.raceStudioManifest)return this.raceStudioManifest;
    const cached=sessionStorage.getItem("ams_racestudio_manifest_v1");
    if(cached){
      try{this.raceStudioManifest=JSON.parse(cached);return this.raceStudioManifest;}catch{}
    }
    const res=await fetch(AMS_CONFIG.raceStudioManifestUrl,{cache:"force-cache"});
    if(!res.ok)throw new Error("Não foi possível carregar as referências GPS.");
    this.raceStudioManifest=await res.json();
    try{sessionStorage.setItem("ams_racestudio_manifest_v1",JSON.stringify(this.raceStudioManifest));}catch{}
    return this.raceStudioManifest;
  },

  score(entry,trackName,configHint=""){
    const targets=this.aliases(trackName),hint=this.normalize(configHint);let score=0;
    for(const target of targets){
      if(!target)continue;
      if(entry.search.includes(target))score=Math.max(score,120);
      const words=target.split(" ").filter(x=>x.length>2);
      if(words.length&&words.every(w=>entry.search.includes(w)))score=Math.max(score,90);
      score+=words.filter(w=>entry.search.includes(w)).length*6;
    }
    if(hint){
      if(entry.search.includes(hint))score+=80;
      const words=hint.split(" ").filter(x=>x.length>2);
      score+=words.filter(w=>entry.search.includes(w)).length*8;
    }
    if(/grand.?prix|gp\b/i.test(entry.config))score+=2;
    return score;
  },

  async resolve(trackName,configHint="",trackId=""){
    const index=await this.getIndex();
    if(!index.length)return null;

    const wantedId=String(trackId||"").trim();
    if(wantedId){
      const exact=index.find(entry=>this.entryTrackId(entry)===wantedId);
      if(exact)return exact;
      // A known SDK TrackID that is absent from the external catalogue is a
      // newer layout. Never substitute an older layout from the same venue.
      return null;
    }

    return index
      .map(entry=>({entry,score:this.score(entry,trackName,configHint)}))
      .sort((a,b)=>b.score-a.score)[0]?.entry||null;
  },

  baseUrl(entry){
    if(entry?.cdnBase)return entry.cdnBase;
    if(entry?.localPath)return AMS_CONFIG.trackRawBase+"/"+this.encodePath(entry.localPath);
    return "";
  },

  configHint(entry){
    if(!entry)return "";
    const raw=this.normalize(entry.config||"");
    const parts=raw.split(" ").filter(Boolean);
    if(parts.length&&/^\d+$/.test(parts[0]))parts.shift();
    return parts.join(" ");
  },

  raceStudioCandidateScore(name,trackName){
    const n=this.normalize(name),words=this.significantWords(trackName);
    if(!words.length)return 0;
    let score=0;
    for(const w of words)if(n.includes(w))score+=25;
    if(words.every(w=>n.includes(w)))score+=100;
    return score;
  },

  async fetchRaceStudioJson(fullName){
    const url=AMS_CONFIG.raceStudioRawBase+"/"+encodeURIComponent(fullName)+".json";
    const res=await fetch(url,{cache:"force-cache"});
    if(!res.ok)return null;
    try{return await res.json();}catch{return null;}
  },

  referenceScore(data,trackName,entry){
    const hay=this.normalize([
      data?.full_name,data?.name,data?.short_name,
      data?.contact?.Nmg,data?.contact?.city
    ].filter(Boolean).join(" "));
    const words=this.significantWords(trackName);
    let score=words.filter(w=>hay.includes(w)).length*35;
    if(words.length&&words.every(w=>hay.includes(w)))score+=100;

    const hint=this.configHint(entry);
    const hintParts=hint.split(" ").filter(Boolean);
    for(const p of hintParts){
      if(hay.includes(p))score+=/^\d+$/.test(p)?130:20;
    }

    // Prefer a proper closed driving reference with known start/finish.
    if(Array.isArray(data?.gps_points)&&data.gps_points.length>20)score+=80;
    if(data?.start_finish)score+=20;
    if(Number(data?.track_length_m)>0)score+=10;
    return score;
  },

  estimateLapLength(telemetry){
    const samples=Array.isArray(telemetry)?telemetry:[];
    if(samples.length<2)return null;
    let total=0,valid=0;
    for(let i=1;i<samples.length;i++){
      const a=samples[i-1],b=samples[i];
      const ta=Number(a?.t),tb=Number(b?.t);
      const sa=Number(a?.speed),sb=Number(b?.speed);
      if(![ta,tb,sa,sb].every(Number.isFinite))continue;
      const dt=tb-ta;
      if(dt<=0||dt>.25)continue;
      total+=(((sa+sb)/2)/3.6)*dt;
      valid++;
    }
    return valid>20&&total>100?total:null;
  },

  metadataTrackLengthM(metadata,estimatedLength=null){
    const raw=String(metadata?.TrackLength||metadata?.trackLength||"").trim().toLowerCase();
    const match=raw.match(/(-?\d+(?:[.,]\d+)?)/);
    if(match){
      const value=Number(match[1].replace(",","."));
      if(Number.isFinite(value)&&value>0){
        if(/\bkm\b/.test(raw))return value*1000;
        if(/\bmi\b|mile/.test(raw))return value*1609.344;
        return value;
      }
    }
    const est=Number(estimatedLength);
    return Number.isFinite(est)&&est>0?est:null;
  },

  rawSampleProgress(sample,index,total){
    const percentKeys=["position","trackPositionPct","track_position_pct"];
    for(const key of percentKeys){
      const value=Number(sample?.[key]);
      if(Number.isFinite(value))return Math.max(0,Math.min(1,value/100));
    }
    const normalizedKeys=["lapDistPct","LapDistPct","lap_dist_pct","trackPosition","track_position","lapPct","lap_pct"];
    for(const key of normalizedKeys){
      const value=Number(sample?.[key]);
      if(Number.isFinite(value)){
        return Math.max(0,Math.min(1,value>1&&value<=100?value/100:value));
      }
    }
    return total>1?index/(total-1):0;
  },

  rotateClosed(points,startIndex){
    if(!points?.length)return [];
    const n=points.length,i=((Math.round(startIndex)%n)+n)%n;
    return [...points.slice(i),...points.slice(0,i)];
  },

  reverseClosedKeepStart(points){
    if(!points?.length)return [];
    if(points.length<2)return [...points];
    return [points[0],...points.slice(1).reverse()];
  },

  centerlineYaw(points,progress,eps=.0015){
    if(!points?.length)return null;
    const sample=p=>{
      const x=((Number(p)%1)+1)%1*points.length;
      const i=Math.floor(x)%points.length,j=(i+1)%points.length,t=x-Math.floor(x);
      return {x:points[i].x+(points[j].x-points[i].x)*t,y:points[i].y+(points[j].y-points[i].y)*t};
    };
    const a=sample(progress-eps),b=sample(progress+eps);
    const dx=b.x-a.x,dy=b.y-a.y;
    if(Math.hypot(dx,dy)<1e-9)return null;
    return Math.atan2(dx,-dy);
  },

  circularFitOffset(points,telemetry){
    const samples=Array.isArray(telemetry)?telemetry:[];
    if(!points?.length||samples.length<20)return null;
    const rows=[];
    const stride=Math.max(1,Math.floor(samples.length/180));
    for(let i=0;i<samples.length;i+=stride){
      const yaw=Number(samples[i]?.yawNorth);
      const speed=Number(samples[i]?.speed);
      if(!Number.isFinite(yaw)||!Number.isFinite(speed)||speed<35)continue;
      const p=this.rawSampleProgress(samples[i],i,samples.length);
      const trackYaw=this.centerlineYaw(points,p);
      if(!Number.isFinite(trackYaw))continue;
      rows.push({p,yaw,trackYaw});
    }
    if(rows.length<12)return null;

    let sx=0,sy=0;
    for(const row of rows){
      const d=this.wrapAngle(row.yaw-row.trackYaw);
      sx+=Math.cos(d);sy+=Math.sin(d);
    }
    const offset=Math.atan2(sy,sx);
    let err=0;
    for(const row of rows){
      const d=this.wrapAngle(row.yaw-(row.trackYaw+offset));
      err+=d*d;
    }
    const rms=Math.sqrt(err/rows.length);
    return {offset,rms,rows:rows.length};
  },

  async artworkStartFinishMarkers(base){
    try{
      const res=await fetch(base+"/start-finish.svg",{cache:"force-cache"});
      if(!res.ok)return null;
      const doc=new DOMParser().parseFromString(await res.text(),"image/svg+xml");
      const src=doc.documentElement;
      if(!src||src.nodeName.toLowerCase()==="parsererror")return null;

      const svg=document.createElementNS("http://www.w3.org/2000/svg","svg");
      svg.setAttribute("aria-hidden","true");
      svg.style.position="absolute";
      svg.style.left="-10000px";
      svg.style.top="-10000px";
      svg.style.width="1920px";
      svg.style.height="1080px";
      svg.style.opacity="0";
      svg.style.pointerEvents="none";
      const vb=src.getAttribute("viewBox");
      if(vb)svg.setAttribute("viewBox",vb);
      svg.replaceChildren(...amsSafeSvgNodes(src));
      document.body.appendChild(svg);

      try{
        // Official layers can instance symbols with <use>. Definitions have
        // local coordinates; only their rendered instances locate the finish.
        for(let depth=0;depth<8;depth++){
          const uses=[...svg.querySelectorAll('use')].filter(el=>!el.closest('defs,symbol'));
          if(!uses.length)break;
          for(const use of uses){
            const href=use.getAttribute('href')||use.getAttribute('xlink:href')||'';
            const target=href.startsWith('#')?doc.getElementById(href.slice(1)):null;
            if(!target){use.remove();continue;}
            const group=document.createElementNS(svg.namespaceURI,'g');
            group.setAttribute('data-ams-ref',href);
            const transform=use.getAttribute('transform');if(transform)group.setAttribute('transform',transform);
            if(target.localName==='symbol'||target.localName==='svg'){
              const instance=document.createElementNS(svg.namespaceURI,'svg');
              for(const key of ['x','y','width','height'])if(use.hasAttribute(key))instance.setAttribute(key,use.getAttribute(key));
              for(const key of ['viewBox','preserveAspectRatio'])if(target.hasAttribute(key))instance.setAttribute(key,target.getAttribute(key));
              instance.replaceChildren(...amsSafeSvgNodes(target));group.appendChild(instance);
            }else{
              const instance=document.createElementNS(svg.namespaceURI,'g');
              instance.setAttribute('transform','translate('+(Number(use.getAttribute('x'))||0)+' '+(Number(use.getAttribute('y'))||0)+')');
              instance.appendChild(target.cloneNode(true));group.appendChild(instance);
            }
            use.replaceWith(group);
          }
        }
        const rootInverse=svg.getScreenCTM().inverse();
        const items=[...svg.querySelectorAll('path,line,rect,polyline,polygon')].filter(el=>!el.closest('defs,symbol,clipPath,mask'));
        const shapes=[];
        for(const el of items){
          try{
            const length=el.getTotalLength();if(!(length>8))continue;
            const matrix=rootInverse.multiply(el.getScreenCTM());
            const point=t=>{const p=el.getPointAtLength(((t%1)+1)%1*length);return new DOMPoint(p.x,p.y).matrixTransform(matrix);};
            const points=Array.from({length:400},(_,i)=>point(i/400));
            const mean={x:points.reduce((s,p)=>s+p.x,0)/points.length,y:points.reduce((s,p)=>s+p.y,0)/points.length};
            let xx=0,yy=0,xy=0;
            for(const p of points){xx+=(p.x-mean.x)**2;yy+=(p.y-mean.y)**2;xy+=(p.x-mean.x)*(p.y-mean.y);}
            const angle=.5*Math.atan2(2*xy,xx-yy),ux=Math.cos(angle),uy=Math.sin(angle);
            const along=points.map(p=>p.x*ux+p.y*uy),across=points.map(p=>-p.x*uy+p.y*ux);
            const lo=Math.min(...along),hi=Math.max(...along),bottom=Math.min(...across),top=Math.max(...across);
            const long=hi-lo,short=Math.max(.5,top-bottom);
            const center={x:(lo+hi)/2*ux-(bottom+top)/2*uy,y:(lo+hi)/2*uy+(bottom+top)/2*ux};
            const labels=[];for(let node=el;node&&node!==svg;node=node.parentElement)labels.push(node.id||'',node.getAttribute('data-ams-ref')||'');
            shapes.push({el,point,points,long,short,center,ux,uy,label:labels.join(' ')});
          }catch{}
        }
        let best=null,bestScore=-Infinity;
        for(const shape of shapes){
          if(shape.long<8||/direction|arrow/i.test(shape.label))continue;
          const aspect=shape.long/shape.short;
          if(aspect<3)continue;
          const score=aspect*8+Math.min(40,shape.long/5)+(/start.*finish/i.test(shape.label)?100:0);
          if(score>bestScore){
            bestScore=score;best=shape;
          }
        }
        if(!best)return null;
        let direction=null,directionScore=-Infinity;
        for(const shape of shapes){
          if(shape===best||shape.long/shape.short>6)continue;
          const points=shape.points;
          const area=points.reduce((sum,p,i)=>{const q=points[(i+1)%points.length];return sum+p.x*q.y-q.x*p.y;},0);
          if(Math.abs(area)<1)continue;
          // The sharpest convex corner is the arrow tip. Rounded shaft ends
          // are measured over a small arc so they cannot be mistaken for it.
          let tip=null,sharpest=0,tipScore=-Infinity;
          for(let i=0;i<points.length;i++){
            for(const sub of [0,.25,.5,.75]){
              const t=(i+sub)/points.length,a=shape.point(t-.008),p=shape.point(t),b=shape.point(t+.008);
              const ax=p.x-a.x,ay=p.y-a.y,bx=b.x-p.x,by=b.y-p.y;
              const turn=Math.atan2(ax*by-ay*bx,ax*bx+ay*by)*Math.sign(area);
              const offAxis=Math.abs(-(p.x-shape.center.x)*shape.uy+(p.y-shape.center.y)*shape.ux)/Math.max(.5,shape.short/2);
              const score=turn-offAxis*.8;
              if(turn>1.3&&score>tipScore){tipScore=score;sharpest=turn;tip={x:p.x-(a.x+b.x)/2,y:p.y-(a.y+b.y)/2};}
            }
          }
          const norm=tip?Math.hypot(tip.x,tip.y):0;
          const score=sharpest+(/direction|arrow/i.test(shape.label)?100:0);
          if(norm>0&&sharpest>1.3&&score>directionScore){directionScore=score;direction={x:tip.x/norm,y:tip.y/norm};}
        }
        return {point:best.center,direction,line:{a:{x:best.center.x-best.ux*best.long/2,y:best.center.y-best.uy*best.long/2},b:{x:best.center.x+best.ux*best.long/2,y:best.center.y+best.uy*best.long/2}}};
      }finally{
        svg.remove();
      }
    }catch(err){
      console.warn("AMS start/finish calibration:",err);
      return null;
    }
  },

  async artworkStartFinishPoint(base){
    return (await this.artworkStartFinishMarkers(base))?.point||null;
  },

  async calibrateArtworkCenterline(base,telemetry){
    if(!this.centerline.length)return null;
    let points=[...this.centerline];
    const markers=await this.artworkStartFinishMarkers(base);
    const start=markers?.point;

    let startIndex=0;
    if(start){
      let best=Infinity;
      for(let i=0;i<points.length;i++){
        const d=(points[i].x-start.x)**2+(points[i].y-start.y)**2;
        if(d<best){best=d;startIndex=i;}
      }
      // Place lap zero on the actual finish-line intersection rather than
      // rounding it to the closest distance sample (or the graphic's center).
      let crossing=null;
      const line=markers.line;
      if(line){
        const sx=line.b.x-line.a.x,sy=line.b.y-line.a.y;
        for(let i=0;i<points.length;i++){
          const a=points[i],b=points[(i+1)%points.length],rx=b.x-a.x,ry=b.y-a.y;
          const den=rx*sy-ry*sx;if(Math.abs(den)<1e-9)continue;
          const qx=line.a.x-a.x,qy=line.a.y-a.y,t=(qx*sy-qy*sx)/den,u=(qx*ry-qy*rx)/den;
          if(t<0||t>1||u<0||u>1)continue;
          const p={x:a.x+t*rx,y:a.y+t*ry},distance=this.distance(p,start);
          if(!crossing||distance<crossing.distance)crossing={index:i,p,distance};
        }
      }
      if(crossing){
        startIndex=crossing.index;
        points=this.resampleClosed([crossing.p,...points.slice(startIndex+1),...points.slice(0,startIndex+1)],points.length);
      }else points=this.rotateClosed(points,startIndex);
    }

    const forward=this.circularFitOffset(points,telemetry);
    const reversedPoints=this.reverseClosedKeepStart(points);
    const reverse=this.circularFitOffset(reversedPoints,telemetry);

    let reversed=false,fit=forward;
    const ahead=points[Math.min(6,points.length-1)],behind=points[(points.length-6)%points.length];
    const dx=ahead.x-behind.x,dy=ahead.y-behind.y,norm=Math.hypot(dx,dy);
    const arrowDot=markers?.direction&&norm>0?(dx*markers.direction.x+dy*markers.direction.y)/norm:null;
    const officialDirection=Number.isFinite(arrowDot)&&Math.abs(arrowDot)>.35;
    if(officialDirection?arrowDot<0:reverse&&(!forward||reverse.rms+0.03<forward.rms)){
      points=reversedPoints;
      fit=reverse;
      reversed=true;
    }

    this.centerline=points;
    this.yawOffset=Number.isFinite(Number(fit?.offset))?Number(fit.offset):0;
    this.artworkCalibration={
      startIndex,
      startAligned:!!start,
      startFinish:markers?.line||null,
      directionSource:officialDirection?'official-arrow':fit?'telemetry':'unknown',
      reversed,
      headingRmsDeg:Number.isFinite(Number(fit?.rms))?fit.rms*180/Math.PI:null,
      sampleCount:Number(fit?.rows)||0
    };
    return this.artworkCalibration;
  },

  lengthMatchScore(referenceLength,estimatedLength){
    const ref=Number(referenceLength),est=Number(estimatedLength);
    if(!Number.isFinite(ref)||ref<=0||!Number.isFinite(est)||est<=0)return 0;
    const rel=Math.abs(ref-est)/ref;
    if(rel<=.025)return 360;
    if(rel<=.05)return 300;
    if(rel<=.10)return 220;
    if(rel<=.16)return 120;
    if(rel<=.25)return 20;
    if(rel>=.45)return -360;
    return -120;
  },

  async resolveRaceStudio(trackName,entry,estimatedLength=null,configHint=""){
    try{
      const manifest=await this.getRaceStudioManifest();
      const ranked=(manifest||[])
        .map(row=>({name:row?.[0]||"",score:this.raceStudioCandidateScore(row?.[0]||"",trackName)}))
        .filter(x=>x.score>0)
        .sort((a,b)=>b.score-a.score)
        .slice(0,10);

      if(!ranked.length)return null;

      const loaded=await Promise.all(ranked.map(async r=>({
        data:await this.fetchRaceStudioJson(r.name),
        baseScore:r.score
      })));

      const winner=loaded
        .filter(x=>x.data&&this.raceStudioLayoutCompatible(x.data,entry,configHint,estimatedLength))
        .map(x=>({
          data:x.data,
          score:x.baseScore
            +this.referenceScore(x.data,trackName,entry)
            +this.lengthMatchScore(x.data?.track_length_m,estimatedLength)
        }))
        .sort((a,b)=>b.score-a.score)[0];

      return winner?.score>=160?winner.data:null;
    }catch(err){
      console.warn("AMS RaceStudio reference:",err);
      return null;
    }
  },

  distance(a,b){
    return Math.hypot(a.x-b.x,a.y-b.y);
  },

  resampleClosed(points,count=2400){
    if(points.length<2)return points;
    const cleaned=[...points];
    if(cleaned.length>2&&this.distance(cleaned[0],cleaned[cleaned.length-1])<.000001)cleaned.pop();

    const seg=[],cum=[0];let total=0;
    for(let i=0;i<cleaned.length;i++){
      const d=this.distance(cleaned[i],cleaned[(i+1)%cleaned.length]);
      seg.push(d);total+=d;cum.push(total);
    }
    if(total<=0)return cleaned;

    const out=[];let segment=0;
    for(let k=0;k<count;k++){
      const target=total*k/count;
      while(segment<seg.length-1&&cum[segment+1]<target)segment++;
      const a=cleaned[segment],b=cleaned[(segment+1)%cleaned.length],len=seg[segment]||1;
      const t=Math.max(0,Math.min(1,(target-cum[segment])/len));
      out.push({x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t});
    }
    return out;
  },

  // Vertical profile for opt-in 3D only. Identical closed distance stations to
  // resampleClosed(), matching GPS reference geometry without phase shifts.
  // Never fabricate a height from TrackAltitude (single venue altitude).
  resampleGpsElevation(points,count=2400,source=""){
    if(!Array.isArray(points)||points.length<24)return null;
    const valid=points.filter(p=>Number.isFinite(p?.x)&&Number.isFinite(p?.y)&&Number.isFinite(p?.alt));
    if(valid.length<points.length*.98)return null;
    let cleaned=[...valid];
    if(cleaned.length>2&&this.distance(cleaned[0],cleaned.at(-1))<.000001)cleaned.pop();
    const values=cleaned.map(p=>p.alt);
    // The source encodes missing altitude as 0. Reject predominantly missing
    // profiles and improbable single-point elevations.
    if(values.filter(v=>v!==0).length<values.length*.9)return null;
    const min=Math.min(...values),max=Math.max(...values);
    if(min< -600||max>9000||max-min<.7)return null;
    const seg=[],cum=[0];let total=0;
    for(let i=0;i<cleaned.length;i++){
      const d=this.distance(cleaned[i],cleaned[(i+1)%cleaned.length]);
      seg.push(d);total+=d;cum.push(total);
    }
    if(total<=0)return null;
    const heights=[];let j=0;
    for(let k=0;k<count;k++){
      const target=total*k/count;
      while(j<seg.length-1&&cum[j+1]<target)j++;
      const a=cleaned[j],b=cleaned[(j+1)%cleaned.length];
      const t=Math.max(0,Math.min(1,(target-cum[j])/(seg[j]||1)));
      heights.push(a.alt+(b.alt-a.alt)*t);
    }
    return {heights,minimumM:min,maximumM:max,source:String(source||"RaceStudio 3 GPS altitude"),count};
  },

  makeGpsProjection(gps){
    const valid=(gps||[])
      .map(p=>({lat:Number(p?.lat),lon:Number(p?.lon)}))
      .filter(p=>Number.isFinite(p.lat)&&Number.isFinite(p.lon));
    if(valid.length<3)return null;

    const lat0=valid.reduce((a,p)=>a+p.lat,0)/valid.length;
    const lon0=valid.reduce((a,p)=>a+p.lon,0)/valid.length;
    const cos=Math.cos(lat0*Math.PI/180);
    const raw=valid.map(p=>({x:(p.lon-lon0)*cos,y:-(p.lat-lat0)}));

    let minX=Infinity,maxX=-Infinity,minY=Infinity,maxY=-Infinity;
    raw.forEach(p=>{minX=Math.min(minX,p.x);maxX=Math.max(maxX,p.x);minY=Math.min(minY,p.y);maxY=Math.max(maxY,p.y);});
    const width=Math.max(1e-9,maxX-minX),height=Math.max(1e-9,maxY-minY);
    const viewW=1000,viewH=600,pad=55;
    const scale=Math.min((viewW-pad*2)/width,(viewH-pad*2)/height);
    const usedW=width*scale,usedH=height*scale;
    const ox=(viewW-usedW)/2,oy=(viewH-usedH)/2;

    return {
      lat0,lon0,cos,minX,minY,scale,ox,oy,
      project:(lat,lon)=>{
        const x=(Number(lon)-lon0)*cos;
        const y=-(Number(lat)-lat0);
        return {x:ox+(x-minX)*scale,y:oy+(y-minY)*scale};
      }
    };
  },

  projectGps(gps){
    const projection=this.makeGpsProjection(gps);
    if(!projection)return [];
    return (gps||[])
      .map(p=>({lat:Number(p?.lat),lon:Number(p?.lon)}))
      .filter(p=>Number.isFinite(p.lat)&&Number.isFinite(p.lon))
      .map(p=>projection.project(p.lat,p.lon));
  },

  drawGpsReference(data){
    const host=this.mapHost();
    const stack=this.mapStack();
    if(!host||!stack)return false;

    this.elevationProfile=null;
    this.gpsProjection=this.makeGpsProjection(data?.gps_points);
    this.yawOffset=0;
    this.artworkCalibration=null;
    const projected=this.gpsProjection
      ?(data?.gps_points||[]).map(p=>this.gpsProjection.project(Number(p?.lat),Number(p?.lon))).filter(p=>Number.isFinite(p.x)&&Number.isFinite(p.y))
      :[];
    if(projected.length<3)return false;

    this.centerline=this.resampleClosed(projected,2400);
    // GPS points include alt_m in the RaceStudio dataset. Preserve precisely
    // the same start, direction and distance spacing as centerline.
    const projectedAltitude=(data?.gps_points||[]).map(p=>{
      const xy=this.gpsProjection.project(Number(p?.lat),Number(p?.lon));
      return {x:xy.x,y:xy.y,alt:p?.alt_m===null?NaN:Number(p?.alt_m)};
    }).filter(p=>Number.isFinite(p.x)&&Number.isFinite(p.y));
    this.elevationProfile=this.resampleGpsElevation(projectedAltitude,this.centerline.length,data?.altitude_source);
    this.activePath=null;
    this.reference={
      source:"RaceStudio 3 GPS",
      name:data?.full_name||data?.name||"",
      lengthM:Number(data?.track_length_m)||null
    };

    stack.querySelectorAll("img.track-layer").forEach(img=>img.remove());
    host.classList.add("gps-reference");
    host.setAttribute("viewBox","0 0 1000 600");
    host.setAttribute("preserveAspectRatio","xMidYMid meet");

    const display=this.centerline.filter((_,i)=>i%3===0);
    const points=display.map(p=>p.x.toFixed(2)+","+p.y.toFixed(2)).join(" ");
    const p0=this.centerline[0],p1=this.centerline[8]||this.centerline[1];
    const dx=p1.x-p0.x,dy=p1.y-p0.y,len=Math.hypot(dx,dy)||1;
    const nx=-dy/len,ny=dx/len,half=13;
    const x1=p0.x+nx*half,y1=p0.y+ny*half,x2=p0.x-nx*half,y2=p0.y-ny*half;

    host.innerHTML=
      '<polyline class="gps-track-shadow" points="'+points+'"></polyline>'+
      '<polyline class="gps-track-line" points="'+points+'"></polyline>'+
      '<line class="gps-start-line" x1="'+x1+'" y1="'+y1+'" x2="'+x2+'" y2="'+y2+'"></line>';

    this.renderDashboardCompareMap();
    requestAnimationFrame(()=>this.setPosition(this.progress));
    return true;
  },

  load(trackName,configHint="",telemetry=null,options={}){
    // Loading/calibration mutates the analysis SVG. Serialize it so an archive
    // request cannot mix its geometry with a native session request mid-load.
    const job=(this.loadQueue||Promise.resolve()).catch(()=>{}).then(async()=>{
      const result=await this.loadTrack(trackName,configHint,telemetry,options);
      if(!result||this.centerline.length<3)return null;
      const identity=this.telemetryTrackIdentity(trackName,configHint,telemetry);
      const map={circuit:trackName,trackId:identity.trackId||this.entryTrackId(result.entry),
        config:result.entry?.config||identity.configHint,source:this.reference?.source||"iRacing artwork",
        alignment:this.artworkCalibration?{...this.artworkCalibration}:null,
        centerline:this.centerline.map(p=>({x:p.x,y:p.y}))};
      this.loadedMap=map;
      document.dispatchEvent(new CustomEvent("ams-track-loaded",{detail:{map,context:this.contextName||'analysis'}}));
      return {...result,map};
    });
    this.loadQueue=job;
    return job;
  },

  async loadTrack(trackName,configHint="",telemetry=null,options={}){
    this.elevationProfile=null;
    this.artworkCalibration=null;
    // R105: a local aerial map (bundled with the app, OpenStreetMap-based) wins when it matches the
    // venue, layout and lap length. It needs no network and uses the same GPS projection as the laps.
    this.aerial=null;
    this.officialCorners=null; // never carry one track's official numbering into the next load
    this.sectorStarts=null;    // set only once a map for this lap has been drawn
    const sectors=this.readSectorStarts(telemetry);
    try{
      const identity=this.telemetryTrackIdentity(trackName,configHint,telemetry);
      const estimated=this.estimateLapLength(telemetry)||this.metadataTrackLengthM(identity.metadata);
      const aerial=await this.resolveAerial(identity,estimated);
      if(aerial&&await this.aerialImageReady(aerial.image)){
        this.elevationProfile=null;this.artworkCalibration=null;this.activeEntry=null;
        if(this.drawAerial(aerial,sectors)){
          const status=this.statusNode();
          if(status)status.textContent="MAPA AÉREO · "+aerial.title+(!aerial.noOsm?" · © OpenStreetMap":"");
          requestAnimationFrame(()=>this.setPosition(this.progress));
          return {entry:null,reference:aerial.reference,aerial:true};
        }
        this.aerial=null;
      }
    }catch(err){this.aerial=null;console.warn("AMS aerial map:",err);}
    const status=this.statusNode();
    try{
      if(status)status.textContent="A localizar referência…";
      const identity=this.telemetryTrackIdentity(trackName,configHint,telemetry);
      const entry=await this.resolve(identity.trackName,identity.configHint,identity.trackId);
      if(identity.trackId&&!entry){
        if(options.localReference&&this.drawGpsReference(options.localReference)){
          this.reference.source="GPS local gravado";
          return {entry:null,reference:options.localReference};
        }
        throw new Error("O catálogo de mapas ainda não contém o TrackID "+identity.trackId+".");
      }
      this.activeEntry=entry;
      this.officialCorners=null;
      const estimatedLength=this.estimateLapLength(telemetry)||this.metadataTrackLengthM(identity.metadata);

      // Prefer a GPS reference only when it is compatible with the exact
      // iRacing layout. Multi-layout venues must never fall back to a generic
      // venue outline (e.g. Indianapolis road accidentally using the oval).
      // A live iRacing TrackID identifies one exact configuration. Its official
      // artwork must win over a venue-level RaceStudio reference, which may be
      // a different layout at multi-configuration venues such as Tsukuba.
      const exactIracing=this.isExactIracingEntry(identity.trackId,entry);
      const reference=exactIracing?null:await this.resolveRaceStudio(identity.trackName,entry,estimatedLength,identity.configHint);
      if(reference&&this.drawGpsReference(reference)){
        if(!(Number(this.reference?.lengthM)>0)){
          this.reference.lengthM=this.metadataTrackLengthM(identity.metadata,estimatedLength);
        }
        const label=reference?.contact?.Nmg||reference?.short_name||reference?.full_name||trackName;
        if(status){
          const len=Number(reference?.track_length_m);
          const match=Number.isFinite(estimatedLength)&&Number.isFinite(len)
            ?" · "+Math.round(estimatedLength)+"m / "+Math.round(len)+"m"
            :"";
          status.textContent="GPS REFERENCE · "+label+match;
        }
        return {entry,reference};
      }

      // Fallback: use the iRacing artwork when a GPS reference is unavailable.
      const base=this.baseUrl(entry);
      if(!base)throw new Error("Traçado não encontrado.");
      const stack=this.mapStack();
      const host=this.mapHost();
      if(!stack||!host)return null;

      host.classList.remove("gps-reference");
      stack.querySelectorAll("img.track-layer").forEach(img=>img.remove());
      const layers=[
        ["background","background.svg"],
        ["inactive","inactive.svg"],
        ["active","active.svg"],
        ["pitroad","pitroad.svg"],
        ["startfinish","start-finish.svg"],
        ["turns","turns.svg"]
      ];
      for(const [cls,file] of layers){
        const img=document.createElement("img");
        img.className="track-layer track-"+cls;
        img.alt="";
        img.src=base+"/"+file;
        img.onerror=()=>img.remove();
        stack.appendChild(img);
      }
      await this.prepareArtworkFallback(base+"/active.svg");
      await this.calibrateArtworkCenterline(base,telemetry);
      const exactLength=this.metadataTrackLengthM(identity.metadata,estimatedLength);
      this.reference={
        source:"iRacing artwork",
        name:[entry?.family,entry?.config].filter(Boolean).join(" · "),
        lengthM:exactLength
      };
      if(status){
        const layout=identity.metadata?.TrackConfigName||this.configHint(entry);
        const id=identity.trackId||this.entryTrackId(entry);
        const cal=this.artworkCalibration;
        const heading=Number.isFinite(cal?.headingRmsDeg)
          ?"ALIGN "+cal.headingRmsDeg.toFixed(1)+"°"+(cal.reversed?" · DIR FIX":"")
          :"";
        status.textContent=["iRacing",id,layout,heading].filter(Boolean).join(" · ")||this.reference.name||trackName;
      }
      await this.loadOfficialCorners(base);
      this.renderDashboardCompareMap();
      requestAnimationFrame(()=>this.setPosition(this.progress));
      return {entry,reference:null};
    }catch(err){
      this.clearLoadedMap();
      if(status)status.textContent="Mapa indisponível";
      console.warn("AMS track map:",err);
      return null;
    }
  },

  sampleCompoundPath(path,count=5000){
    const total=path.getTotalLength(),points=[];
    for(let i=0;i<count;i++){
      const p=path.getPointAtLength(total*i/(count-1));
      points.push({x:p.x,y:p.y});
    }
    return points;
  },

  splitContours(points){
    if(points.length<20)return [];
    let jumpIndex=-1,jumpDistance=-1;
    const distances=[];
    for(let i=1;i<points.length;i++){
      const d=this.distance(points[i-1],points[i]);
      distances.push(d);
      if(d>jumpDistance){jumpDistance=d;jumpIndex=i;}
    }
    const sorted=[...distances].sort((a,b)=>a-b);
    const typical=sorted[Math.floor(sorted.length*.75)]||1;
    if(jumpDistance<typical*8)return [points];
    return [points.slice(0,jumpIndex),points.slice(jumpIndex)];
  },

  pointAtSequence(seq,fraction){
    if(!seq.length)return {x:0,y:0};
    const n=seq.length;
    const x=((fraction%1)+1)%1*(n-1);
    const i=Math.floor(x),j=(i+1)%n,t=x-i;
    return {x:seq[i].x+(seq[j].x-seq[i].x)*t,y:seq[i].y+(seq[j].y-seq[i].y)*t};
  },

  nearestIndex(seq,target,expected,windowSize){
    const n=seq.length;
    let bestIndex=((expected%n)+n)%n,best=Infinity;
    for(let d=-windowSize;d<=windowSize;d++){
      const i=((expected+d)%n+n)%n;
      const dist=this.distance(seq[i],target);
      if(dist<best){best=dist;bestIndex=i;}
    }
    return bestIndex;
  },

  smoothClosed(points,radius=4){
    if(points.length<radius*2+1)return points;
    return points.map((_,i)=>{
      let x=0,y=0,w=0;
      for(let d=-radius;d<=radius;d++){
        const p=points[(i+d+points.length)%points.length];
        const weight=radius+1-Math.abs(d);
        x+=p.x*weight;y+=p.y*weight;w+=weight;
      }
      return {x:x/w,y:y/w};
    });
  },

  buildArtworkCenterline(a,b,count=2000){
    if(!a.length)return [];
    if(!b.length)return this.resampleClosed(a,count);

    let start=0,best=Infinity;
    for(let i=0;i<b.length;i++){
      const d=this.distance(a[0],b[i]);
      if(d<best){best=d;start=i;}
    }

    const aForward=a[Math.min(8,a.length-1)];
    const bPlus=b[(start+8)%b.length],bMinus=b[(start-8+b.length)%b.length];
    const dir=this.distance(aForward,bPlus)<=this.distance(aForward,bMinus)?1:-1;
    const raw=[],localWindow=Math.max(18,Math.floor(b.length*.018));

    for(let k=0;k<count;k++){
      const ai=Math.min(a.length-1,Math.floor(k*a.length/count));
      const p1=a[ai];
      const predicted=((start+dir*Math.floor(k*b.length/count))%b.length+b.length)%b.length;
      const bi=this.nearestIndex(b,p1,predicted,localWindow);
      const p2=b[bi];
      raw.push({x:(p1.x+p2.x)/2,y:(p1.y+p2.y)/2});
    }

    return this.resampleClosed(this.smoothClosed(raw,5),2400);
  },

  async prepareArtworkFallback(activeUrl){
    this.activePath=null;
    this.centerline=[];
    const host=this.mapHost();
    if(!host)return;

    const res=await fetch(activeUrl,{cache:"force-cache"});
    if(!res.ok)throw new Error("Mapa oficial indisponível: HTTP "+res.status);
    const doc=new DOMParser().parseFromString(await res.text(),"image/svg+xml");
    const src=doc.documentElement;
    const viewBox=src.getAttribute("viewBox");
    if(viewBox)host.setAttribute("viewBox",viewBox);
    const par=src.getAttribute("preserveAspectRatio");
    if(par)host.setAttribute("preserveAspectRatio",par);
    host.replaceChildren(...amsSafeSvgNodes(src));

    const paths=[...host.querySelectorAll("path")];
    let best=null,bestLen=0;
    for(const p of paths){
      try{
        const len=p.getTotalLength();
        if(len>bestLen){best=p;bestLen=len;}
      }catch{}
    }
    if(!best)throw new Error("O SVG oficial não contém um traçado válido.");
    this.activePath=best;
    const cached=this.artworkGeometryCache.get(activeUrl);
    if(cached)this.centerline=cached.map(p=>({...p}));
    else{
      const contours=this.splitContours(this.sampleCompoundPath(best,5000)).sort((x,y)=>y.length-x.length);
      this.centerline=this.buildArtworkCenterline(contours[0]||[],contours[1]||[]);
      this.artworkGeometryCache.set(activeUrl,this.centerline.map(p=>({...p})));
    }
    requestAnimationFrame(()=>this.setPosition(this.progress));
  },

  renderDashboardCompareMap(){
    if(this.background)return false;
    const host=this.mapHost();
    const stack=this.mapStack();
    if(!host||!stack||!this.centerline.length)return false;

    // Race Control now uses exactly the same calibrated centerline geometry
    // as Lap Compare. Do not mix the original iRacing artwork layers with a
    // separately-derived moving point.
    stack.querySelectorAll("img.track-layer").forEach(img=>img.remove());
    host.classList.remove("gps-reference");
    host.classList.add("dashboard-compare-map");
    host.setAttribute("preserveAspectRatio","xMidYMid meet");

    const base=this.centerline
      .filter((_,i)=>i%2===0)
      .map(p=>p.x.toFixed(2)+","+p.y.toFixed(2))
      .join(" ");
    const point=this.localPoint(this.progress)||this.centerline[0];

    const aerialHtml=this.aerialMarkup();
    host.classList.toggle("ams-aerial",!!this.aerialShown);this.osmCredit(host);
    host.innerHTML=aerialHtml+
      '<polyline class="compare-focus-track-edge" points="'+base+'"></polyline>'+
      '<polyline class="compare-focus-track-road" points="'+base+'"></polyline>'+
      '<circle id="dashboardMapCursor" class="dashboard-map-cursor" cx="'+point.x.toFixed(2)+'" cy="'+point.y.toFixed(2)+'" r="9"></circle>';

    const legacy=document.getElementById("carDot");
    if(legacy)legacy.style.display="none";
    return true;
  },

  localPoint(progress){
    const pts=this.centerline;
    if(!pts.length)return null;
    const p=((Number(progress)%1)+1)%1;
    const x=p*pts.length,i=Math.floor(x)%pts.length,j=(i+1)%pts.length,t=x-Math.floor(x);
    return {x:pts[i].x+(pts[j].x-pts[i].x)*t,y:pts[i].y+(pts[j].y-pts[i].y)*t};
  },

  analysisViewBox(){
    const host=this.mapHost();
    return host?.getAttribute("viewBox")||"0 0 1000 600";
  },

  slicePoints(start,end,steps=80){
    const out=[];
    for(let i=0;i<=steps;i++){
      const p=start+(end-start)*i/steps;
      const pt=this.localPoint(p);
      if(pt)out.push(pt);
    }
    return out;
  },

  renderAnalysisMap(segments=[],events=[]){
    const svg=document.getElementById("analysisTrackSvg");
    if(!svg||!this.centerline.length)return;
    svg.setAttribute("viewBox",this.analysisViewBox());
    svg.setAttribute("preserveAspectRatio","xMidYMid meet");

    const full=this.centerline.filter((_,i)=>i%3===0).map(p=>p.x.toFixed(2)+","+p.y.toFixed(2)).join(" ");
    let html=this.aerialMarkup({labels:false})+'<polyline class="analysis-track-base" points="'+full+'"></polyline>';
    svg.classList.toggle("ams-aerial",!!this.aerialShown);this.osmCredit(svg);

    for(const s of segments||[]){
      const pts=this.slicePoints(Number(s.start)||0,Number(s.end)||0,50);
      if(pts.length<2)continue;
      const cls=!Number.isFinite(Number(s.delta))?"neutral":Number(s.delta)>0.003?"loss":Number(s.delta)<-0.003?"gain":"neutral";
      const pp=pts.map(p=>p.x.toFixed(2)+","+p.y.toFixed(2)).join(" ");
      html+='<polyline class="analysis-track-segment '+cls+'" points="'+pp+'"><title>MS'+(s.index||"")+' · '+(Number.isFinite(Number(s.delta))?((s.delta>=0?"+":"")+Number(s.delta).toFixed(3)+"s"):"—")+'</title></polyline>';
    }

    for(const e of events||[]){
      const pt=this.localPoint(Number(e.position)||0);if(!pt)continue;
      const cls=e.type==="brake"?"brake-event":"throttle-event";
      html+='<circle class="analysis-event '+cls+'" cx="'+pt.x.toFixed(2)+'" cy="'+pt.y.toFixed(2)+'" r="7"><title>'+(e.type==="brake"?"Brake":"Throttle")+' · '+((Number(e.position)||0)*100).toFixed(1)+'%</title></circle>';
    }

    // Turn labels are deliberately painted on the Gain/Loss analysis SVG.
    // The iRacing turns.svg layer is only mounted on the dashboard map, not here.
    // T1..Tn = validated official artwork numbering; C1..Cn = geometry estimates.
    const turns=this.detectCorners();
    if(turns.length){
      const verified=turns.every(t=>t.official===true);
      for(const turn of turns){
        const pt=this.localPoint(turn.p);
        if(!pt)continue;
        const n=Number(turn.index);
        if(!Number.isInteger(n)||n<1||n>99)continue;
        const label=(verified?"T":"C")+n;
        const kind=verified?"oficial":"estimada";
        html+='<g class="ams-turn-marker '+(verified?'official':'estimated')+'" transform="translate('+pt.x.toFixed(2)+' '+pt.y.toFixed(2)+')">'+
          '<circle r="17" fill="#09121e" fill-opacity=".92" stroke="'+(verified?'#53b5fa':'#e5b55c')+'" stroke-width="2"/>'+
          '<text x="0" y="5" text-anchor="middle" font-size="14" font-weight="700" fill="#f4f8fc">'+label+'</text>'+
          '<title>Curva '+n+' · numeração '+kind+'</title></g>';
      }
    }

    const cursor=this.localPoint(this.progress)||this.centerline[0];
    html+='<circle id="analysisTrackCursor" class="analysis-track-cursor" cx="'+cursor.x.toFixed(2)+'" cy="'+cursor.y.toFixed(2)+'" r="10"></circle>';
    svg.innerHTML=html;
  },

  setAnalysisPosition(progress){
    const p=Number(progress);
    if(!Number.isFinite(p))return;
    const cursor=document.getElementById("analysisTrackCursor"),pt=this.localPoint(p);
    if(!cursor||!pt)return;
    cursor.setAttribute("cx",pt.x.toFixed(2));
    cursor.setAttribute("cy",pt.y.toFixed(2));
  },

  gpsSampleLatLon(sample){
    const lat=Number(sample?.lat ?? sample?.Lat ?? sample?.latitude ?? sample?.Latitude);
    const lon=Number(sample?.lon ?? sample?.Lon ?? sample?.longitude ?? sample?.Longitude);
    return Number.isFinite(lat)&&Number.isFinite(lon)?{lat,lon}:null;
  },

  hasRealGps(lap){
    const samples=lap?.samples||[];
    if(!samples.length||!this.gpsProjection)return false;
    let count=0;
    for(const s of samples){
      if(this.gpsSampleLatLon(s)&&++count>=20)return true;
    }
    return false;
  },

  nearestCenterlineStation(point,expectedP=0){
    if(!point||!this.centerline.length)return null;
    const n=this.centerline.length;
    const expected=Math.max(0,Math.min(n-1,Math.round(expectedP*n)));
    const radius=Math.max(80,Math.round(n*.04));
    let bestIndex=expected,best=Infinity;
    for(let d=-radius;d<=radius;d++){
      let i=(expected+d)%n;if(i<0)i+=n;
      const q=this.centerline[i];
      const dist=(q.x-point.x)**2+(q.y-point.y)**2;
      if(dist<best){best=dist;bestIndex=i;}
    }
    return {index:bestIndex,q:bestIndex/n,distance:Math.sqrt(best)};
  },

  reconstructGpsTrajectory(lap){
    if(!this.gpsProjection||!this.centerline.length)return null;
    const samples=(lap?.samples||[]).filter(s=>Number.isFinite(Number(s?._p))&&this.gpsSampleLatLon(s));
    if(samples.length<20)return null;

    const metersPerUnit=this.viewUnitsToMeters();
    const maxPoints=1400,step=Math.max(1,Math.floor(samples.length/maxPoints));
    const points=[];

    for(let i=0;i<samples.length;i+=step){
      const s=samples[i],geo=this.gpsSampleLatLon(s);
      const pt=this.gpsProjection.project(geo.lat,geo.lon);
      const nearest=this.nearestCenterlineStation(pt,Number(s._p));
      const station=nearest?.q??Number(s._p);
      const center=this.localPoint(station),tan=this.centerTangent(station,.0012);
      let lateralM=null;
      if(center&&tan&&Number.isFinite(metersPerUnit)){
        const nx=-tan.y,ny=tan.x;
        lateralM=((pt.x-center.x)*nx+(pt.y-center.y)*ny)*metersPerUnit;
      }
      points.push({p:Number(s._p),q:station,x:pt.x,y:pt.y,lateralM});
    }

    const last=samples[samples.length-1];
    if(points[points.length-1]?.p<Number(last._p)-.0001){
      const geo=this.gpsSampleLatLon(last),pt=this.gpsProjection.project(geo.lat,geo.lon);
      const nearest=this.nearestCenterlineStation(pt,Number(last._p));
      points.push({p:Number(last._p),q:nearest?.q??Number(last._p),x:pt.x,y:pt.y,lateralM:null});
    }

    return {
      points,
      sync:points.map(p=>({p:p.p,q:p.q})),
      rmse:0,
      headingRmsDeg:0,
      maxLateralM:Math.max(0,...points.map(p=>Math.abs(Number(p.lateralM)||0))),
      source:"GPS REAL · iRacing Lat/Lon",
      realGps:true
    };
  },

  wrapAngle(angle){
    let a=Number(angle)||0;
    while(a>Math.PI)a-=Math.PI*2;
    while(a<-Math.PI)a+=Math.PI*2;
    return a;
  },

  trackYawAt(progress){
    const t=this.centerTangent(progress,.0012);
    if(!t)return null;
    // yawNorth convention: 0 = north/up, +PI/2 = east/right.
    // SVG artwork is not guaranteed to be north-aligned, so apply the
    // constant heading offset estimated from the lap telemetry.
    return this.wrapAngle(Math.atan2(t.x,-t.y)+(Number(this.yawOffset)||0));
  },

  buildTrackSync(lap){
    const samples=(lap?.samples||[]).filter(s=>
      Number.isFinite(Number(s?._p))&&Number.isFinite(Number(s?.yawNorth))
    );
    if(samples.length<20||!this.centerline.length)return null;

    const stride=Math.max(1,Math.floor(samples.length/450));
    const control=[];
    let prevQ=0;

    for(let i=0;i<samples.length;i+=stride){
      const s=samples[i],p=Math.max(0,Math.min(1,Number(s._p)));
      const window=.010;
      const lo=Math.max(i?prevQ+.000001:0,p-window,0);
      const hi=Math.min(1,p+window);
      let bestQ=Math.max(lo,Math.min(hi,p)),best=Infinity;

      for(let k=0;k<=48;k++){
        const q=lo+(hi-lo)*k/48;
        const ty=this.trackYawAt(q);
        if(!Number.isFinite(ty))continue;
        const err=this.wrapAngle(Number(s.yawNorth)-ty);
        const cost=err*err+50*(q-p)*(q-p);
        if(cost<best){best=cost;bestQ=q;}
      }
      prevQ=bestQ;
      control.push({p,q:bestQ});
    }

    const lastSample=samples[samples.length-1];
    if(control[control.length-1]?.p<Number(lastSample._p)-.001){
      control.push({p:Number(lastSample._p),q:Math.max(prevQ,Math.min(1,Number(lastSample._p)))});
    }

    const endQ=control[control.length-1]?.q||1;
    control.forEach(x=>{
      x.q=Math.max(0,Math.min(1,x.q+x.p*(1-endQ)));
    });

    // Light smoothing of the p->q warp while preserving monotonicity.
    const smoothed=control.map((x,i)=>{
      let sum=0,w=0;
      for(let d=-2;d<=2;d++){
        const j=Math.max(0,Math.min(control.length-1,i+d));
        const ww=3-Math.abs(d);
        sum+=control[j].q*ww;w+=ww;
      }
      return {...x,q:sum/w};
    });
    for(let i=1;i<smoothed.length;i++){
      smoothed[i].q=Math.max(smoothed[i].q,smoothed[i-1].q+.000001);
    }
    const end=smoothed[smoothed.length-1]?.q||1;
    smoothed.forEach(x=>x.q=Math.max(0,Math.min(1,x.q+x.p*(1-end))));
    return smoothed;
  },

  mappedProgress(sync,p){
    if(!sync?.length)return Math.max(0,Math.min(1,Number(p)||0));
    const x=Math.max(0,Math.min(1,Number(p)||0));
    if(x<=sync[0].p)return sync[0].q;
    if(x>=sync[sync.length-1].p)return sync[sync.length-1].q;
    let lo=0,hi=sync.length-1;
    while(hi-lo>1){
      const m=(lo+hi)>>1;
      if(sync[m].p<=x)lo=m;else hi=m;
    }
    const a=sync[lo],b=sync[hi],span=b.p-a.p||1,t=(x-a.p)/span;
    return a.q+(b.q-a.q)*t;
  },

  smoothCircularValues(values,radius){
    if(!values.length)return [];
    return values.map((_,i)=>{
      let sum=0,w=0;
      for(let d=-radius;d<=radius;d++){
        let j=i+d;
        while(j<0)j+=values.length;
        while(j>=values.length)j-=values.length;
        const ww=radius+1-Math.abs(d);
        sum+=values[j]*ww;w+=ww;
      }
      return sum/w;
    });
  },

  reconstructRelativeTrajectory(lap){
    const samples=(lap?.samples||[]).filter(s=>
      Number.isFinite(Number(s?._p))&&
      Number.isFinite(Number(s?.yawNorth))
    );
    if(samples.length<20||!Number.isFinite(Number(this.reference?.lengthM)))return null;

    const lengthM=Number(this.reference.lengthM);
    const rows=samples.map(s=>{
      const p=Math.max(0,Math.min(1,Number(s._p)));

      // CRITICAL: LapDistPct is the longitudinal station for comparison.
      // Never warp p toward a yaw/nearest-point fit from another lap.
      // A and REF must remain independent so their true lateral difference
      // is not hidden by a dynamic spatial re-alignment.
      const q=p;
      const ty=this.trackYawAt(q);
      const err=Number.isFinite(ty)?this.wrapAngle(Number(s.yawNorth)-ty):0;
      return {p,q,err};
    });

    let lateral=0;
    const raw=[0];
    for(let i=1;i<rows.length;i++){
      const a=rows[i-1],b=rows[i];
      const ds=Math.max(0,(b.q-a.q)*lengthM);
      const e=(a.err+b.err)/2;
      lateral+=Math.tan(Math.max(-.32,Math.min(.32,e)))*ds;
      raw.push(lateral);
    }

    // Legacy laps without Lat/Lon still need drift removal because yaw
    // integration cannot recover an absolute lateral origin. This correction
    // is performed independently per lap and never references the other lap.
    const end=raw[raw.length-1]||0;
    const closed=raw.map((v,i)=>v-end*rows[i].p);
    const radius=Math.max(6,Math.round(rows.length*.05));
    const trend=this.smoothCircularValues(closed,radius);
    const lateralM=closed.map((v,i)=>v-trend[i]);

    const metersPerUnit=this.viewUnitsToMeters();
    if(!Number.isFinite(metersPerUnit)||metersPerUnit<=0)return null;

    const points=rows.map((r,i)=>{
      const center=this.localPoint(r.q),tan=this.centerTangent(r.q,.0012);
      if(!center||!tan)return null;
      const nx=-tan.y,ny=tan.x;
      const offset=lateralM[i]/metersPerUnit;
      return {p:r.p,q:r.q,x:center.x+nx*offset,y:center.y+ny*offset,lateralM:lateralM[i]};
    }).filter(Boolean);

    const headingRms=Math.sqrt(rows.reduce((sum,r)=>sum+r.err*r.err,0)/rows.length)*180/Math.PI;
    return {
      points,
      sync:rows.map(r=>({p:r.p,q:r.q})),
      rmse:headingRms,
      headingRmsDeg:headingRms,
      maxLateralM:Math.max(...lateralM.map(Math.abs)),
      source:"LapDistPct fixed station + yawNorth + GPS centerline",
      fixedStation:true
    };
  },

  // Compatibility wrapper retained for diagnostics/smoke tests.
  integrateTrajectory(lap){
    const reconstructed=this.reconstructRelativeTrajectory(lap);
    return reconstructed?.points||[];
  },

  reconstructTrajectory(lap){
    if(!lap||!this.centerline.length)return null;

    // Exact mode for new recordings: use the car's real geographic position.
    if(this.hasRealGps(lap)){
      return this.reconstructGpsTrajectory(lap);
    }

    // Fallback for legacy laps without Lat/Lon. Each lap is reconstructed
    // independently on the fixed LapDistPct station; no A<->REF sync warp.
    if(Number.isFinite(Number(this.reference?.lengthM))){
      const fit=this.reconstructRelativeTrajectory(lap);
      if(fit)fit.source="ESTIMATED · fixed LapDistPct + yawNorth";
      return fit;
    }

    return null;
  },

  trajectoryPoint(points,progress){
    if(!points?.length)return null;
    const p=Math.max(0,Math.min(1,Number(progress)||0));
    if(p<=points[0].p)return points[0];
    if(p>=points[points.length-1].p)return points[points.length-1];

    let lo=0,hi=points.length-1;
    while(hi-lo>1){
      const m=(lo+hi)>>1;
      if(points[m].p<=p)lo=m;else hi=m;
    }
    const a=points[lo],b=points[hi],span=b.p-a.p||1,t=(p-a.p)/span;
    return {p,x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t};
  },

  svgPath(points){
    if(!points?.length)return "";
    return points.map((p,i)=>(i?"L":"M")+p.x.toFixed(2)+" "+p.y.toFixed(2)).join(" ");
  },

  trajectoryPathUntil(points,progress){
    if(!points?.length)return "";
    const p=Math.max(0,Math.min(1,Number(progress)||0));
    const out=[];
    for(const pt of points){
      if(Number(pt.p)<p)out.push(pt);
      else break;
    }
    const end=this.trajectoryPoint(points,p);
    if(end)out.push(end);
    return this.svgPath(out);
  },

  viewUnitsToMeters(){
    if(!this.centerline.length||!Number.isFinite(Number(this.reference?.lengthM)))return null;
    let len=0;
    for(let i=1;i<this.centerline.length;i++)len+=this.distance(this.centerline[i-1],this.centerline[i]);
    len+=this.distance(this.centerline[this.centerline.length-1],this.centerline[0]);
    return len>0?Number(this.reference.lengthM)/len:null;
  },

  renderTrajectoryCompare(lapA,lapRef=null){
    const svg=document.getElementById("trajectoryCompareSvg");
    const status=document.getElementById("trajectoryCompareStatus");
    if(!svg||!this.centerline.length||!lapA){
      this.trajectoryCompare=null;
      if(status)status.textContent="SEM TRAJECTÓRIA";
      return;
    }

    // Reconstruct each lap independently. The reference is never used to
    // reposition, stretch or phase-warp Lap A.
    const ref=lapRef?this.reconstructTrajectory(lapRef):null;
    const a=this.reconstructTrajectory(lapA);
    if(!a){
      this.trajectoryCompare=null;
      if(status)status.textContent="DADOS INSUFICIENTES";
      return;
    }

    this.trajectoryCompare={a,ref};
    svg.setAttribute("viewBox",this.analysisViewBox());
    svg.setAttribute("preserveAspectRatio","xMidYMid meet");

    const base=this.centerline.filter((_,i)=>i%3===0).map(p=>p.x.toFixed(2)+","+p.y.toFixed(2)).join(" ");
    const pathA=this.svgPath(a.points);
    const pathR=ref?this.svgPath(ref.points):"";
    const start=this.localPoint(0)||this.centerline[0];

    let html=this.aerialMarkup()+'<polyline class="trajectory-track-base" points="'+base+'"></polyline>';
    svg.classList.toggle("ams-aerial",!!this.aerialShown);this.osmCredit(svg);
    html+='<path class="trajectory-line trajectory-a ghost" d="'+pathA+'"></path>';
    html+='<path id="trajectoryProgressA" class="trajectory-line trajectory-a progress" d="'+pathA+'"></path>';
    if(ref){
      html+='<path class="trajectory-line trajectory-ref ghost" d="'+pathR+'"></path>';
      html+='<path id="trajectoryProgressRef" class="trajectory-line trajectory-ref progress" d="'+pathR+'"></path>';
    }
    html+='<circle id="trajectoryMarkerA" class="ams-lap-marker ams-lap-marker-a" r="6" visibility="hidden"></circle>';
    if(ref)html+='<circle id="trajectoryMarkerRef" class="ams-lap-marker ams-lap-marker-ref" r="5" visibility="hidden"></circle>';
    svg.innerHTML=html;

    requestAnimationFrame(()=>this.setTrajectoryPosition(this.progress));

    if(status){
      const quality=Math.max(a.rmse,ref?.rmse||0);
      const real=Boolean(a.realGps&&(!ref||ref.realGps));
      status.textContent=(ref?"A + REF":"A")+" · "+(real?"GPS REAL":"ESTIMATED")+" · "+(real?"LAT/LON":"LAPDIST + YAW")+" · RMS "+quality.toFixed(1)+"°";
      status.dataset.mode=real?"gps":"estimated";
      const source=document.getElementById("trajectorySource");
      if(source)source.textContent=real?"iRacing Lat/Lon · GPS real":"Estimativa · LapDistPct + YawNorth";
    }
  },

  setTrajectoryPosition(progress){
    const data=this.trajectoryCompare;
    if(!data)return;
    const p=Math.max(0,Math.min(1,Number(progress)||0));

    const update=(name,fit)=>{
      if(!fit)return;
      const path=document.getElementById("trajectoryProgress"+(name==="Ref"?"Ref":"A"));
      const pt=this.trajectoryPoint(fit.points,p);
      if(path)path.setAttribute("d",this.trajectoryPathUntil(fit.points,p));
      return pt;
    };

    const pa=update("A",data.a),pr=update("Ref",data.ref);
    const marker=(id,point)=>{
      const el=document.getElementById(id);if(!el)return;
      if(!point||!Number.isFinite(point.x)||!Number.isFinite(point.y)){el.setAttribute("visibility","hidden");return;}
      el.setAttribute("cx",point.x);el.setAttribute("cy",point.y);el.setAttribute("visibility","visible");
    };
    marker("trajectoryMarkerA",pa);marker("trajectoryMarkerRef",pr);
    const progressText=document.getElementById("trajectoryProgressText");
    if(progressText)progressText.textContent=(p*100).toFixed(1)+"%";

    const sep=document.getElementById("trajectorySeparation");
    if(sep){
      const metersPerUnit=this.viewUnitsToMeters();
      const d=pa&&pr?this.distance(pa,pr):null;
      sep.textContent=Number.isFinite(d)&&Number.isFinite(metersPerUnit)?(d*metersPerUnit).toFixed(2)+" m":"—";
    }
  },

  centerTangent(progress,eps=.0025){
    const p0=this.localPoint(Math.max(0,progress-eps));
    const p1=this.localPoint(Math.min(.999999,progress+eps));
    if(!p0||!p1)return null;
    const dx=p1.x-p0.x,dy=p1.y-p0.y,n=Math.hypot(dx,dy)||1;
    return {x:dx/n,y:dy/n};
  },

  cornerMetric(progress){
    const e=.006;
    const a=this.centerTangent(Math.max(.001,progress-e),.002);
    const b=this.centerTangent(Math.min(.999,progress+e),.002);
    if(!a||!b)return {angle:0,sign:0};
    const cross=a.x*b.y-a.y*b.x;
    const dot=Math.max(-1,Math.min(1,a.x*b.x+a.y*b.y));
    const angle=Math.atan2(cross,dot);
    return {angle,sign:Math.sign(angle)};
  },

  // Official iRacing numbered turns: SVG labels are in the same coordinates
  // as active.svg. Never use labels from another layout or unvalidated mapping.
  async loadOfficialCorners(base){
    this.officialCorners=null;
    if(this.reference?.source!=="iRacing artwork"||!this.centerline?.length)return;
    const count=Number(this.activeEntry?.cornersPerLap);
    if(!Number.isInteger(count)||count<1||count>60)return;
    try{
      const res=await fetch(base+"/turns.svg",{cache:"force-cache"});
      if(!res.ok)return;
      const doc=new DOMParser().parseFromString(await res.text(),"image/svg+xml");
      if(doc.querySelector("parsererror"))return;
      const labels=[];
      for(const el of doc.querySelectorAll("text")){
        const raw=(el.textContent||"").replace(/\s/g,"").trim();
        if(!/^\d{1,2}$/.test(raw))continue;
        const number=Number(raw),transform=el.getAttribute("transform")||"";
        const m=transform.match(/translate\(\s*([-+\d.eE]+)[\s,]+([-+\d.eE]+)/);
        // Supported labels have an absolute translate() and numeric text.
        if(!m||number<1||number>count)continue;
        const x=Number(m[1]),y=Number(m[2]);
        if(Number.isFinite(x)&&Number.isFinite(y))labels.push({number,x,y});
      }
      if(labels.length!==count||new Set(labels.map(x=>x.number)).size!==count)return;
      labels.sort((a,b)=>a.number-b.number);
      if(labels.some((x,i)=>x.number!==i+1))return;
      const pts=this.centerline;
      const xs=pts.map(p=>p.x),ys=pts.map(p=>p.y);
      const diag=Math.hypot(Math.max(...xs)-Math.min(...xs),Math.max(...ys)-Math.min(...ys))||1;
      const mapped=labels.map(l=>{
        let best=Infinity,index=-1;
        for(let i=0;i<pts.length;i++){
          const d=(pts[i].x-l.x)**2+(pts[i].y-l.y)**2;
          if(d<best){best=d;index=i;}
        }
        return {...l,p:index/pts.length,distance:Math.sqrt(best)};
      });
      if(mapped.some(x=>x.distance>diag*.22))return;
      // Validate that the numbered turns progress in the same direction as the
      // calibrated lap, permitting a single wrap at start/finish.
      const steps=mapped.map((x,i)=>((mapped[(i+1)%count].p-x.p+1)%1));
      if(steps.some(d=>d<.003||d>.27)||Math.abs(steps.reduce((a,b)=>a+b,0)-1)>.06)return;
      this.officialCorners=mapped.map((x,i)=>{
        const before=steps[(i+count-1)%count],after=steps[i];
        const half=Math.min(.018,before*.38,after*.38);
        const metric=this.cornerMetric(x.p);
        return {index:x.number,p:x.p,sign:metric.sign,direction:metric.sign>0?"Direita":metric.sign<0?"Esquerda":"—",
          entry:Math.max(0,x.p-half),exit:Math.min(1,x.p+half),
          official:true,label:"Curva "+x.number};
      }).filter(x=>x.exit>x.entry);
      if(this.officialCorners.length!==count)this.officialCorners=null;
    }catch(err){this.officialCorners=null;console.warn("AMS official turn labels:",err);}
  },

  detectCorners(){
    if(this.officialCorners?.length)return this.officialCorners;
    if(this.centerline.length<50)return [];
    const candidates=[];
    const count=320;
    for(let i=8;i<count-8;i++){
      const p=i/count,m=this.cornerMetric(p);
      const mag=Math.abs(m.angle);
      if(mag<.012)continue;
      candidates.push({p,mag,sign:m.sign});
    }
    const local=candidates.filter((c,i,a)=>{
      const prev=a[i-1]?.mag??-Infinity,next=a[i+1]?.mag??-Infinity;
      return c.mag>=prev&&c.mag>=next;
    }).sort((a,b)=>b.mag-a.mag);

    // Avoid creating more geometric corners than the official matched layout has.
    // SVG turns.svg supplies the actual official labels visually; geometric apex
    // estimates remain approximate, so do not claim official positions or names.
    const officialCount=Number(this.activeEntry?.cornersPerLap);
    const limit=Number.isInteger(officialCount)&&officialCount>0&&officialCount<100?officialCount:18;
    const selected=[];
    const circularDistance=(a,b)=>{const d=Math.abs(a-b);return Math.min(d,1-d);};
    for(const c of local){
      if(selected.every(x=>circularDistance(x.p,c.p)>.027)){
        selected.push(c);
        if(selected.length>=limit)break;
      }
    }
    return selected.sort((a,b)=>a.p-b.p).map((x,i)=>({
      index:i+1,p:x.p,sign:x.sign,direction:x.sign>0?"Direita":"Esquerda",
      entry:Math.max(0,x.p-.016),exit:Math.min(1,x.p+.016)
    }));
  },

  trajectoryLateralOffset(fit,progress){
    if(!fit)return null;
    const point=this.trajectoryPoint(fit.points,progress);
    const station=fit.sync?this.mappedProgress(fit.sync,progress):progress;
    const center=this.localPoint(station),t=this.centerTangent(station);
    if(!point||!center||!t)return null;
    const nx=-t.y,ny=t.x;
    return (point.x-center.x)*nx+(point.y-center.y)*ny;
  },

  trajectoryInsideOffset(fit,progress,turnSign){
    const lateral=this.trajectoryLateralOffset(fit,progress);
    if(!Number.isFinite(lateral))return null;
    return -turnSign*lateral;
  },

  trajectoryApex(fit,corner){
    if(!fit)return null;
    let best=null;
    const start=Math.max(0,corner.p-.022),end=Math.min(1,corner.p+.022);
    for(let i=0;i<=44;i++){
      const p=start+(end-start)*i/44;
      const inside=this.trajectoryInsideOffset(fit,p,corner.sign);
      if(!Number.isFinite(inside))continue;
      if(!best||inside>best.inside)best={p,inside};
    }
    return best;
  },

  trajectoryCoachRows(lapA,lapRef,dataOverride=null){
    const data=dataOverride||this.trajectoryCompare;
    if(!data?.a||!data?.ref||!lapA||!lapRef)return [];
    const mpu=this.viewUnitsToMeters();
    const lengthM=Number(this.reference?.lengthM);
    const corners=this.detectCorners();

    return corners.map(corner=>{
      const entryA=this.trajectoryInsideOffset(data.a,corner.entry,corner.sign);
      const entryR=this.trajectoryInsideOffset(data.ref,corner.entry,corner.sign);
      const exitA=this.trajectoryInsideOffset(data.a,corner.exit,corner.sign);
      const exitR=this.trajectoryInsideOffset(data.ref,corner.exit,corner.sign);
      const apexA=this.trajectoryApex(data.a,corner);
      const apexR=this.trajectoryApex(data.ref,corner);

      const entryDiff=Number.isFinite(entryA)&&Number.isFinite(entryR)&&Number.isFinite(mpu)?(entryA-entryR)*mpu:null;
      const exitDiff=Number.isFinite(exitA)&&Number.isFinite(exitR)&&Number.isFinite(mpu)?(exitA-exitR)*mpu:null;
      const apexShift=apexA&&apexR&&Number.isFinite(lengthM)?(apexA.p-apexR.p)*lengthM:null;

      const speedA=apexA?AMSAnalysis.interpolate(lapA,apexA.p,"speed"):null;
      const speedR=apexR?AMSAnalysis.interpolate(lapRef,apexR.p,"speed"):null;
      const tAe=AMSAnalysis.timeAt(lapA,corner.entry),tAx=AMSAnalysis.timeAt(lapA,corner.exit);
      const tRe=AMSAnalysis.timeAt(lapRef,corner.entry),tRx=AMSAnalysis.timeAt(lapRef,corner.exit);
      const zoneDelta=[tAe,tAx,tRe,tRx].every(Number.isFinite)?(tAx-tAe)-(tRx-tRe):null;

      return {
        ...corner,
        apexA:apexA?.p??corner.p,apexR:apexR?.p??corner.p,
        entryDiff,exitDiff,apexShift,
        speedA,speedR,
        speedDelta:Number.isFinite(speedA)&&Number.isFinite(speedR)?speedA-speedR:null,
        zoneDelta
      };
    });
  },

  trajectoryLineText(value,phase){
    if(!Number.isFinite(value)||Math.abs(value)<.25)return phase+" semelhante à referência";
    return phase+" "+Math.abs(value).toFixed(1)+" m mais "+(value>0?"interior":"exterior");
  },

  trajectoryApexText(value){
    if(!Number.isFinite(value)||Math.abs(value)<2)return "apex semelhante";
    return "apex "+Math.abs(value).toFixed(0)+" m "+(value>0?"mais tardio":"antecipado");
  },

  trajectoryCoachMessage(row){
    if(!row)return "Fora de uma zona de curva analisada.";
    const parts=[
      "Curva "+row.index+" "+row.direction.toLowerCase(),
      this.trajectoryLineText(row.entryDiff,"entrada"),
      this.trajectoryApexText(row.apexShift),
      this.trajectoryLineText(row.exitDiff,"saída")
    ];
    if(Number.isFinite(row.speedDelta))parts.push("apex "+(row.speedDelta>=0?"+":"")+row.speedDelta.toFixed(1)+" km/h");
    if(Number.isFinite(row.zoneDelta))parts.push("Δ zona "+(row.zoneDelta>=0?"+":"")+row.zoneDelta.toFixed(3)+"s");
    return parts.join(" · ");
  },

  renderTrajectoryCoaching(lapA,lapRef){
    const body=document.getElementById("trajectoryCoachBody");
    const current=document.getElementById("trajectoryCoachCurrent");
    if(!body)return;

    if(!lapRef||!this.trajectoryCompare?.ref){
      this.trajectoryCoaching=[];
      body.innerHTML='<tr><td colspan="7">Seleciona uma volta de referência compatível.</td></tr>';
      if(current)current.textContent="Seleciona uma volta de referência para comparar entrada, apex e saída.";
      return;
    }

    const rows=this.trajectoryCoachRows(lapA,lapRef);
    this.trajectoryCoaching=rows;
    body.innerHTML="";
    const fmtLine=v=>Number.isFinite(v)?((v>=0?"+":"")+v.toFixed(1)+" m"):"—";
    const fmtApex=v=>Number.isFinite(v)?((v>=0?"+":"")+v.toFixed(0)+" m"):"—";
    const fmtSpeed=(a,r)=>Number.isFinite(a)&&Number.isFinite(r)?a.toFixed(1)+" / "+r.toFixed(1):"—";
    const fmtDelta=v=>Number.isFinite(v)?((v>=0?"+":"")+v.toFixed(3)+"s"):"—";

    for(const row of rows){
      const tr=document.createElement("tr");
      tr.className="trajectory-coach-row";
      tr.dataset.corner=String(row.index);
      tr.innerHTML='<td><strong>C'+row.index+'</strong></td>'+
        '<td>'+row.direction+'</td>'+
        '<td class="'+(Math.abs(row.entryDiff||0)>.7?"trajectory-diff":"")+'">'+fmtLine(row.entryDiff)+'</td>'+
        '<td>'+fmtApex(row.apexShift)+'</td>'+
        '<td class="'+(Math.abs(row.exitDiff||0)>.7?"trajectory-diff":"")+'">'+fmtLine(row.exitDiff)+'</td>'+
        '<td>'+fmtSpeed(row.speedA,row.speedR)+' km/h</td>'+
        '<td class="'+(!Number.isFinite(row.zoneDelta)?"":row.zoneDelta>0?"loss-cell":"gain-cell")+'">'+fmtDelta(row.zoneDelta)+'</td>';
      tr.title=this.trajectoryCoachMessage(row);
      tr.addEventListener("click",()=>{
        this.setTrajectoryPosition(row.apexA);
        this.setTrajectoryCoachingPosition(row.apexA);
        document.dispatchEvent(new CustomEvent("ams-trajectory-seek",{detail:{progress:row.apexA}}));
      });
      body.appendChild(tr);
    }
    if(!rows.length)body.innerHTML='<tr><td colspan="7">Não foi possível detetar zonas de curva.</td></tr>';
    this.setTrajectoryCoachingPosition(this.progress);
  },

  setTrajectoryCoachingPosition(progress){
    const rows=this.trajectoryCoaching||[];
    const p=Math.max(0,Math.min(1,Number(progress)||0));
    let active=null,best=Infinity;
    for(const row of rows){
      const d=Math.abs(row.p-p);
      if(d<best){best=d;active=row;}
    }
    if(best>.045)active=null;

    document.querySelectorAll(".trajectory-coach-row").forEach(el=>{
      el.classList.toggle("active",active&&Number(el.dataset.corner)===active.index);
    });
    const current=document.getElementById("trajectoryCoachCurrent");
    if(current)current.textContent=active?this.trajectoryCoachMessage(active):"Replay fora de uma zona de curva analisada.";
  },

  parseViewBox(){
    const parts=this.analysisViewBox().trim().split(/\s+/).map(Number);
    if(parts.length===4&&parts.every(Number.isFinite))return {x:parts[0],y:parts[1],w:parts[2],h:parts[3]};
    return {x:0,y:0,w:1000,h:600};
  },

  constrainTrajectoryToTrack(fit,halfWidthM=6.5){
    if(!fit?.points?.length)return fit;
    const metersPerUnit=this.viewUnitsToMeters();
    if(!Number.isFinite(metersPerUnit)||metersPerUnit<=0)return fit;
    const halfUnits=halfWidthM/metersPerUnit;
    const points=fit.points.map(pt=>{
      const station=Number.isFinite(Number(pt.q))?Number(pt.q):pt.p;
      const center=this.localPoint(station),tan=this.centerTangent(station);
      if(!center||!tan)return pt;
      const nx=-tan.y,ny=tan.x;
      const lateral=(pt.x-center.x)*nx+(pt.y-center.y)*ny;
      const clipped=Math.max(-halfUnits,Math.min(halfUnits,lateral));
      return {p:pt.p,x:center.x+nx*clipped,y:center.y+ny*clipped};
    });
    return {...fit,points};
  },

  focusedStrokeWidths(){
    const metersPerUnit=this.viewUnitsToMeters();
    if(!Number.isFinite(metersPerUnit)||metersPerUnit<=0){
      return {edge:18,road:13,line:2.4,marker:4};
    }
    const unitsPerMeter=1/metersPerUnit;
    return {
      edge:Math.max(6,Math.min(18,9.5*unitsPerMeter)),
      road:Math.max(4.5,Math.min(14,7.5*unitsPerMeter)),
      line:Math.max(.9,Math.min(2.2,.42*unitsPerMeter)),
      marker:Math.max(1.8,Math.min(4.2,1.0*unitsPerMeter))
    };
  },

  renderFocusedCompare(lapA,lapRef){
    const svg=document.getElementById("compareFocusSvg");
    const mini=document.getElementById("compareMiniMapSvg");
    const status=document.getElementById("compareFocusStatus");
    if(!svg||!mini||!this.centerline.length||!lapA||!lapRef){
      this.focusedCompare=null;
      if(status)status.textContent="SEM COMPARAÇÃO";
      return false;
    }

    const full=this.parseViewBox();
    const base=this.centerline.filter((_,i)=>i%2===0).map(p=>p.x.toFixed(2)+","+p.y.toFixed(2)).join(" ");
    svg.setAttribute("viewBox",full.x+" "+full.y+" "+full.w+" "+full.h);
    svg.setAttribute("preserveAspectRatio","xMidYMid meet");
    const aerialBase=this.aerialMarkup({labels:false});
    svg.classList.toggle("ams-aerial",!!this.aerialShown);this.osmCredit(svg);mini.classList.toggle("ams-aerial",!!this.aerialShown);this.osmCredit(mini);
    svg.innerHTML=aerialBase+
      '<polyline class="compare-focus-track-edge" points="'+base+'"></polyline>'+
      '<polyline class="compare-focus-track-road" points="'+base+'"></polyline>';
    mini.setAttribute("viewBox",full.x+" "+full.y+" "+full.w+" "+full.h);
    mini.setAttribute("preserveAspectRatio","xMidYMid meet");
    mini.innerHTML=aerialBase+'<polyline class="compare-mini-track" points="'+base+'"></polyline>';

    const refRaw=this.reconstructTrajectory(lapRef);
    const aRaw=this.reconstructTrajectory(lapA);
    if(!aRaw||!refRaw){
      this.focusedCompare=null;
      if(status)status.textContent="MAPA OK · TRAJECTÓRIA INSUFICIENTE";
      return false;
    }

    // Never clip one line toward the centre/reference in comparison view.
    // Preserve the reconstructed coordinates exactly as produced for each lap.
    const ref=refRaw;
    const a=aRaw;
    const data={
      a,ref,lapA,lapRef,
      coaching:this.trajectoryCoachRows(lapA,lapRef,{a,ref}),
      progress:0
    };
    this.focusedCompare=data;

    const pathA=this.svgPath(a.points),pathR=this.svgPath(ref.points);
    const sw=this.focusedStrokeWidths();

    svg.setAttribute("preserveAspectRatio","xMidYMid meet");
    svg.innerHTML=aerialBase+
      '<polyline class="compare-focus-track-edge" style="stroke-width:'+sw.edge.toFixed(2)+'" points="'+base+'"></polyline>'+
      '<polyline class="compare-focus-track-road" style="stroke-width:'+sw.road.toFixed(2)+'" points="'+base+'"></polyline>'+
      '<path class="compare-focus-line trajectory-a ghost" style="stroke-width:'+Math.max(1,sw.line*.72).toFixed(2)+'" d="'+pathA+'"></path>'+
      '<path class="compare-focus-line trajectory-ref ghost" style="stroke-width:'+Math.max(1,sw.line*.72).toFixed(2)+'" d="'+pathR+'"></path>'+
      '<path id="compareFocusProgressA" class="compare-focus-line trajectory-a progress" style="stroke-width:'+sw.line.toFixed(2)+'" d=""></path>'+
      '<path id="compareFocusProgressRef" class="compare-focus-line trajectory-ref progress" style="stroke-width:'+sw.line.toFixed(2)+'" d=""></path>'+
      '<circle id="compareLapMarkerA" class="ams-lap-marker ams-lap-marker-a" r="6" visibility="hidden"></circle>'+
      '<circle id="compareLapMarkerRef" class="ams-lap-marker ams-lap-marker-ref" r="5" visibility="hidden"></circle>';

    mini.setAttribute("viewBox",full.x+" "+full.y+" "+full.w+" "+full.h);
    mini.setAttribute("preserveAspectRatio","xMidYMid meet");
    mini.innerHTML=aerialBase+
      '<polyline class="compare-mini-track" points="'+base+'"></polyline>'+
      '<path class="compare-mini-line trajectory-a" d="'+pathA+'"></path>'+
      '<path class="compare-mini-line trajectory-ref" d="'+pathR+'"></path>';

    requestAnimationFrame(()=>this.setFocusedComparePosition(0));

    if(status){
      const real=Boolean(a.realGps&&ref.realGps);
      status.textContent=(real?"GPS REAL":"ESTIMATED")+" · FOLLOW · A vs REF";
      status.dataset.mode=real?"gps":"estimated";
    }
    const coach=document.getElementById("compareFocusCoach");
    if(coach&&!a.realGps&&!ref.realGps){
      coach.dataset.mode="estimated";
    }
    return true;
  },

  setFocusedCompareZoom(value){
    const z=Number(value);
    if(Number.isFinite(z)&&z>=1.5&&z<=12)this.focusedCompareZoom=z;
    if(this.focusedCompare){
      const d=this.focusedCompare;
      if(d.mode==="time"){
        this.setFocusedComparePositions(d.progressA||0,d.progressRef||0,{mode:"time",elapsedSec:d.replayTime||0});
      }else{
        this.setFocusedComparePosition(d.progress||0);
      }
    }
  },

  nearestFocusedCoach(progress){
    const rows=this.focusedCompare?.coaching||[];
    let best=null,distance=Infinity;
    for(const row of rows){
      const d=Math.abs(Number(row.p)-progress);
      if(d<distance){distance=d;best=row;}
    }
    return distance<=.055?best:null;
  },

  setFocusedComparePositions(progressA,progressRef,options={}){
    const data=this.focusedCompare,svg=document.getElementById("compareFocusSvg");
    if(!data||!svg)return null;

    const pA=Math.max(0,Math.min(1,Number(progressA)||0));
    const pR=Math.max(0,Math.min(1,Number(progressRef)||0));
    const mode=options.mode==="time"?"time":"position";
    data.progress=mode==="position"?pA:data.progress;
    data.progressA=pA;
    data.progressRef=pR;
    data.mode=mode;
    data.replayTime=Number(options.elapsedSec)||0;

    const pa=this.trajectoryPoint(data.a.points,pA);
    const pr=this.trajectoryPoint(data.ref.points,pR);
    const fallbackP=(pA+pR)/2;
    const center=pa&&pr?{x:(pa.x+pr.x)/2,y:(pa.y+pr.y)/2}:pa||pr||this.localPoint(fallbackP);
    if(!center)return null;

    const full=this.parseViewBox();
    const zoom=this.focusedCompareZoom||4;
    const vw=full.w/zoom,vh=full.h/zoom;
    svg.setAttribute("viewBox",(center.x-vw/2)+" "+(center.y-vh/2)+" "+vw+" "+vh);

    const update=(pathId,fit,p)=>{
      if(!fit)return;
      const path=document.getElementById(pathId);
      if(path)path.setAttribute("d",this.trajectoryPathUntil(fit.points,p));
    };

    update("compareFocusProgressA",data.a,pA);
    update("compareFocusProgressRef",data.ref,pR);
    const marker=(id,pt)=>{
      const el=document.getElementById(id);if(!el)return;
      if(!pt||!Number.isFinite(pt.x)||!Number.isFinite(pt.y)){el.setAttribute("visibility","hidden");return;}
      el.setAttribute("cx",pt.x);el.setAttribute("cy",pt.y);el.setAttribute("visibility","visible");
    };
    marker("compareLapMarkerA",pa);marker("compareLapMarkerRef",pr);

    const metersPerUnit=this.viewUnitsToMeters();
    let separation=null;
    if(mode==="time"&&Number.isFinite(Number(this.reference?.lengthM))){
      separation=Math.abs(pA-pR)*Number(this.reference.lengthM);
    }else if(pa&&pr&&Number.isFinite(metersPerUnit)){
      separation=this.distance(pa,pr)*metersPerUnit;
    }

    // Delta is always evaluated at Lap A's current station. In time replay
    // this is the real gain/loss accumulated when A reaches that position.
    const ta=AMSAnalysis.timeAt(data.lapA,pA);
    const tr=AMSAnalysis.timeAt(data.lapRef,pA);
    const delta=Number.isFinite(ta)&&Number.isFinite(tr)?ta-tr:null;

    const set=(id,value)=>{const el=document.getElementById(id);if(el)el.textContent=value;};
    if(mode==="time"&&Math.abs(pA-pR)>.00005){
      set("compareFocusPosition","A "+(pA*100).toFixed(1)+"% · R "+(pR*100).toFixed(1)+"%");
    }else{
      set("compareFocusPosition",(pA*100).toFixed(1)+"%");
    }
    set("compareFocusSeparation",Number.isFinite(separation)?separation.toFixed(1)+" m":"—");
    set("compareFocusDelta",Number.isFinite(delta)?((delta>=0?"+":"")+delta.toFixed(3)+"s"):"—");

    const coach=this.nearestFocusedCoach(pA);
    const coachEl=document.getElementById("compareFocusCoach");
    if(coachEl){
      coachEl.classList.toggle("active",Boolean(coach));
      const estimated=!(data.a?.realGps&&data.ref?.realGps);
      const msg=coach?this.trajectoryCoachMessage(coach):(mode==="time"?"Replay temporal · ganho/perda real entre voltas":"Zona de reta · comparação por posição");
      coachEl.textContent=(estimated?"ESTIMATIVA · ":"")+msg;
    }

    const status=document.getElementById("compareFocusStatus");
    if(status){
      const real=Boolean(data.a?.realGps&&data.ref?.realGps);
      status.textContent=(real?"GPS REAL":"ESTIMATED")+" · "+(mode==="time"?"TIME DELTA":"POSITION")+" · A vs REF";
      status.dataset.mode=real?"gps":"estimated";
    }

    return {pA,pRef:pR,delta,separation,elapsedSec:data.replayTime};
  },

  setFocusedComparePosition(progress){
    const p=Math.max(0,Math.min(1,Number(progress)||0));
    return this.setFocusedComparePositions(p,p,{mode:"position"});
  },

  setFocusedCompareReplayTime(elapsedSec){
    const data=this.focusedCompare;
    if(!data)return null;
    const duration=Math.max(Number(data.lapA?.lapTimeSec)||0,Number(data.lapRef?.lapTimeSec)||0,.001);
    const t=Math.max(0,Math.min(duration,Number(elapsedSec)||0));
    const pA=AMSAnalysis.progressAtTime(data.lapA,t);
    const pR=AMSAnalysis.progressAtTime(data.lapRef,t);
    return this.setFocusedComparePositions(pA,pR,{mode:"time",elapsedSec:t});
  },

  positionElement(el,progress){
    const svg=document.getElementById("trackMotionSvg"),point=this.localPoint(progress);
    if(!el||!svg||!point)return;
    const matrix=svg.getScreenCTM();
    if(!matrix)return;
    const screen=new DOMPoint(point.x,point.y).matrixTransform(matrix);
    const stage=document.querySelector(".track-stage")?.getBoundingClientRect();
    if(!stage)return;
    el.style.left=(screen.x-stage.left)+"px";
    el.style.top=(screen.y-stage.top)+"px";
  },

  setPosition(progress){
    this.progress=((Number(progress)%1)+1)%1;
    if(this.background)return;
    const point=this.localPoint(this.progress);
    const svgCursor=document.getElementById("dashboardMapCursor");
    if(svgCursor&&point){
      svgCursor.setAttribute("cx",point.x.toFixed(2));
      svgCursor.setAttribute("cy",point.y.toFixed(2));
      return;
    }
    this.positionElement(document.getElementById("carDot"),this.progress);
  },

  renderCars(rows=[],ownPilotId=null){
    const stage=document.querySelector(".track-stage");
    if(!stage||!this.centerline.length)return;
    stage.querySelectorAll(".map-car-dot").forEach(el=>el.remove());

    for(const row of rows){
      const pos=AMSSupabase.samplePosition(row?.sample);
      if(pos===null)continue;
      const isOwn=ownPilotId&&row.pilot_id===ownPilotId;
      if(isOwn){this.setPosition(pos);continue;}

      const el=document.createElement("div");
      el.className="map-car-dot";
      const number=row?.sample?.carNumber??row?.sample?.car_number??row?.sample?.number??"";
      const driver=row?.sample?.driverName??row?.sample?.driver_name??row?.sample?.name??"";
      el.title=[number?("#"+String(number).replace("#","")):"",driver].filter(Boolean).join(" ");
      if(number)el.dataset.label=String(number).replace("#","");
      stage.appendChild(el);
      this.positionElement(el,pos);
    }
  },

  tick(trackPosition=null){
    this.phase+=.04;
    const next=Number.isFinite(Number(trackPosition))?Number(trackPosition):(this.progress+.0018)%1;
    this.setPosition(next);
  }
};

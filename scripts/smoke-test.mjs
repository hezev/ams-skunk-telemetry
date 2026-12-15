import fs from "node:fs";

const read=p=>fs.readFileSync(p,"utf8");
const index=read("wwwroot/portal.html");
const app=read("wwwroot/js/app.js");
const analysis=read("wwwroot/js/analysis.js");
const charts=read("wwwroot/js/charts.js");
const track=read("wwwroot/js/track-map.js");
const ui=read("wwwroot/js/engineering-ui.js");

for(const [name,src] of [["app",app],["analysis",analysis],["charts",charts],["track-map",track],["engineering-ui",ui]]){
  try{ new Function(src); }
  catch(err){ throw new Error(name+" syntax: "+err.message); }
}

for(const id of ["telemetryLapSelect","engineeringAnalysisMount"]){
  if(!index.includes('id="'+id+'"')) throw new Error("Missing index id "+id);
}

for(const id of ["zoomStart","zoomEnd","miniSectorCount","trajectoryCompareSvg","trajectoryCompareStatus","sectorAnalysisBody","miniSectorBody","drivingEventsBody"]){
  if(!ui.includes('id="'+id+'"')) throw new Error("Missing engineering UI id "+id);
}
// R116: o portal web não tem Comparação de voltas, Análise de sessão, referência na Telemetria nem mapa 3D.
for(const gone of ['data-view="compare"','data-view="engineer"','<section id="compare"','<section id="engineer"','id="telemetryReferenceSelect"','id="telemetryReferenceTime"','id="telemetryLapDelta"','data-trace="delta"','ams-dual-map-3d']){
  if(index.includes(gone)) throw new Error("Removed web feature is back: "+gone);
}
for(const gone of ['id="analysisTrackSvg"','id="trajectoryCoachBody"','<th>Ref</th>','Ref offset']){
  if(ui.includes(gone)) throw new Error("Reference-only analysis UI is back: "+gone);
}

for(const token of ["prepareLap","comparisonProfile","detectEvents","segmentStats"]){
  if(!analysis.includes(token)) throw new Error("Missing analysis function "+token);
}
for(const token of ["setReference","setZoom","timeDelta","cursorCallback"]){
  if(!charts.includes(token)) throw new Error("Missing chart capability "+token);
}
for(const token of ["renderAnalysisMap","setAnalysisPosition","GPS REFERENCE","renderTrajectoryCompare","setTrajectoryPosition","integrateTrajectory","renderTrajectoryCoaching","setTrajectoryCoachingPosition","detectCorners","renderFocusedCompare","setFocusedComparePosition","setFocusedCompareZoom","estimateLapLength","lengthMatchScore","buildTrackSync","mappedProgress","reconstructRelativeTrajectory","gpsSampleLatLon","hasRealGps","reconstructGpsTrajectory","hasMultipleConfigurations","metadataTrackLengthM","artworkStartFinishPoint","calibrateArtworkCenterline","circularFitOffset","yawOffset","MAPA OK · TRAJECTÓRIA INSUFICIENTE","renderDashboardCompareMap","dashboardMapCursor"]){
  if(!track.includes(token)) throw new Error("Missing map capability "+token);
}
for(const token of ["refreshEngineeringAnalysis","renderMiniSectors","renderDrivingEvents","setZoomWindow","ams-trajectory-seek","startCompareReplay","setCompareProgress","seekCompare"]){
  if(!app.includes(token)) throw new Error("Missing app capability "+token);
}


// Layout regressions: map first, compact expandable charts second, coaching in a separate panel.
const telemetryIndex=index.slice(index.indexOf('<section id="telemetry"'),index.indexOf('</section>',index.indexOf('<section id="telemetry"')));
const mapPos=telemetryIndex.indexOf('id="telemetryMapFirst"');
const chartPos=telemetryIndex.indexOf('class="telemetry-grid telemetry-grid-dense"');
const analysisPos=telemetryIndex.indexOf('id="engineeringAnalysisMount"');
if(mapPos<0||chartPos<0||analysisPos<0||!(mapPos<chartPos&&chartPos<analysisPos)){
  throw new Error("Telemetry map / charts / analysis order regression");
}
const expand=read("wwwroot/js/ams-telemetry-expand.js");
const compact=read("wwwroot/css/portal.css"); // R115: legacy layers consolidated, cascade order kept
try{new Function(expand);}catch(err){throw new Error("Telemetry expand syntax: "+err.message);}
for(const token of ["ams-trajectory-coach-panel","trajectory-coach-current","trajectory-coach-table-wrap","telemetryMapFirst","ams-chart-expanded","AMSCharts?.drawAll"]){
  if(!expand.includes(token))throw new Error("Missing map, coach or chart expansion integration: "+token);
}
for(const token of [".ams-chart-expanded","height:102px","height:90px"]){
  if(!compact.includes(token))throw new Error("Missing compact/expanded chart styling: "+token);
}

for(const id of ["trajectoryMarkerA","trajectoryMarkerRef","compareLapMarkerA","compareLapMarkerRef"]){if(!track.includes(id))throw new Error("Missing visible lap marker "+id);}

// Production presentation integrity: every linked local CSS/JS asset must exist.
const assetRefs=[...index.matchAll(/<(?:script|link)\b[^>]*(?:src|href)="((?:css|js)\/[^"]+)"/g)]
  .map(match=>match[1].split("?")[0]);
for(const asset of assetRefs){
  if(!fs.existsSync("wwwroot/"+asset))throw new Error("Missing deployed asset: "+asset);
}
// R115: the legacy layers live in css/portal.css in their original cascade order, one marker per source.
const bundle=read("wwwroot/css/portal.css");
const idx=name=>bundle.indexOf("/* \u2500\u2500 "+name+" \u2500\u2500 */");
for(const [before,after] of [
  ["ams-square-compact.css","ams-workstation-v7.css"],
  ["ams-telemetry-expand.css","ams-workstation-v7.css"],
  ["ams-workstation-v7.css","ams-dashboard-engineer-v8.css"],
  ["ams-dashboard-engineer-v8.css","ams-records-setup-v9.css"]
]){
  if(idx(before)<0||idx(after)<0||idx(before)>=idx(after))throw new Error("Workstation CSS load order regression: "+before+" -> "+after);
}
const cssLinks=assetRefs.filter(path=>path.endsWith(".css"));
if(cssLinks[0]!=="css/portal.css"||!cssLinks.includes("css/ams-polish-r112.css")||cssLinks.indexOf("css/portal.css")>cssLinks.indexOf("css/ams-polish-r112.css"))
  throw new Error("portal.css must load first, before the desktop layers");
if(index.includes('data-view="overlay-builder"'))throw new Error("Overlay Builder unexpectedly restored to navigation");


const cursorMethod=charts.match(/  setCompareExternalCursors\(a,b\)\{[\s\S]*?\n  \},/);
if(!cursorMethod)throw new Error("Missing Compare cursor update method");
const {setCompareExternalCursors}=new Function("return ({"+cursorMethod[0]+"})")();
const chartState={compareCursorA:undefined,compareCursorB:undefined,cursorPos:.4,scheduleDraw(){}};
setCompareExternalCursors.call(chartState,.2,.7);
if(chartState.compareCursorA!==.2||chartState.compareCursorB!==.7)throw new Error("Compare replay cursors not synchronized");
setCompareExternalCursors.call(chartState,null,null);
if(chartState.compareCursorA!==null||chartState.compareCursorB!==null)throw new Error("Cleared Compare cursors incorrectly snap to start");
setCompareExternalCursors.call(chartState,0,1);
if(chartState.compareCursorA!==0||chartState.compareCursorB!==1)throw new Error("Valid Compare 0% or 100% cursor rejected");

console.log("AMS engineering telemetry smoke test: OK");

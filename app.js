// GISC 6363 · Web Map connection. The web map supplies styling and the basemap.
// The layer item ID lets us identify the data even if its title changes.
const WEB_MAP_ID = "9a1be03553294cf39d26bd58d4919cc1";
const LAYER_ID = "844378e1c18c464b9c60b534cca4c51a";
const SERVICE = "https://services2.arcgis.com/VNo0ht0YPXJoI4oE/arcgis/rest/services/tx_origins/FeatureServer/0";
const byId = id => document.getElementById(id);
const fmt = n => n.toLocaleString("en-US");
let hosted, backup, mapElement, current;
let request = 0;
let pending;

// Check the entire layer before changing any displayed total.
function validate(rows) {
  const tracts = new Set(), counties = new Set();
  let total = 0, beyond = 0;
  for (const p of rows) {
    if (!/^48\d{9}$/.test(p.geoid) || !String(p.geoid).startsWith(String(p.county_id)) ||
        !Number.isInteger(p.women) || p.women <= 0 || !Number.isFinite(p.drive_min) ||
        p.drive_min < 0 || !Number.isFinite(p.lon) || !Number.isFinite(p.lat) ||
        (p.drive_min > 30 ? "Beyond 30" : "Within 30") !== p.band30) {
      throw Error("A tract record failed validation.");
    }
    tracts.add(String(p.geoid));
    counties.add(String(p.county_id));
    total += p.women;
    if (p.drive_min > 30) beyond += p.women;
  }
  if (rows.length !== 6841 || tracts.size !== 6841 || counties.size !== 254 ||
      total !== 6101798 || beyond !== 274954) throw Error("Unexpected Texas totals. Check the layer.");
  return {rows, total, beyond, counties:counties.size};
}

// Query all object IDs, then fetch 500 at a time, below the service's 2,000-row limit.
// Batches cover disjoint ranges of the sorted object IDs. Recheck membership after loading.
async function readHostedLayer(layer, signal) {
  const ids = (await layer.queryObjectIds({where:"1=1"}, {signal})).sort((a,b) => a-b);
  if (new Set(ids).size !== 6841 || ids.length !== 6841) throw Error("Check the tract count.");
  const rows = [];
  const field = layer.objectIdField;
  async function batch(part) {
    const result = await layer.queryFeatures({
      where: field + " >= " + part[0] + " AND " + field + " <= " + part[part.length-1],
      outFields:["*"], returnGeometry:true, outSpatialReference:{wkid:4326}
    }, {signal});
    if (result.exceededTransferLimit && part.length > 1) {
      const half = Math.floor(part.length/2);
      await batch(part.slice(0,half));
      return batch(part.slice(half));
    }
    const expected = new Set(part);
    for (const feature of result.features) {
      const p = feature.attributes;
      if (!expected.delete(p[field])) throw Error("Unexpected object ID.");
      rows.push({...p, geoid:String(p.geoid), county_id:String(p.county_id),
        lon:feature.geometry.x, lat:feature.geometry.y});
    }
    if (expected.size) throw Error("Missing tract records.");
  }
  for (let i = 0; i < ids.length; i += 2000) {
    const group = [];
    for (let j = i; j < Math.min(ids.length,i+2000); j+=500) group.push(batch(ids.slice(j,j+500)));
    await Promise.all(group);
    if (!signal.aborted) byId("detail").textContent = fmt(rows.length) + " of " + fmt(ids.length) + " hosted points checked";
  }
  return validate(rows);
}

// Each view draws its details from the same validated row, including the full
// Census identifier. A missing flag is different from a confirmed "No".
function flagText(value) {
  if (value === 1 || value === "1") return "Yes";
  if (value === 0 || value === "0") return "No";
  return "Unknown";
}

function tractDetails(row) {
  if (!row) {
    const message = document.createElement("p");
    message.textContent = "This point could not be matched to a tract. Reload the map and try again.";
    return message;
  }
  const fields = [
    ["Tract ID", row.geoid],
    ["Women ages 15–44", fmt(row.women)],
    ["Drive time", row.drive_min.toFixed(2) + " min"],
    ["Road gap over 1 km", flagText(row.road_flag)],
    ["Origin outside tract", flagText(row.out_flag)]
  ];
  // Inline styles travel with the content into the ArcGIS component.
  const list = document.createElement("dl");
  list.style.cssText = "margin:0;padding:0;font:14px/1.35 'Segoe UI',system-ui,sans-serif;font-variant-numeric:tabular-nums";
  for (const [label, value] of fields) {
    const line = document.createElement("div");
    line.style.cssText = "display:flex;align-items:baseline;justify-content:space-between;gap:2px 10px;flex-wrap:wrap;padding:5px 0;margin:0";
    if (list.childElementCount) line.style.borderTop = "1px solid #dbe6e3";
    const term = document.createElement("dt");
    term.style.cssText = "margin:0;font-weight:400";
    term.textContent = label;
    const answer = document.createElement("dd");
    answer.style.cssText = "margin:0 0 0 auto;font-weight:650;white-space:nowrap";
    answer.textContent = value;
    line.append(term, answer);
    list.append(line);
  }
  return list;
}

function configurePopup(layer, rows) {
  // Object IDs are valid for this layer load only. Use each to retrieve the
  // verified row, then render the 11-digit Census identifier as text.
  const idField = layer.objectIdField;
  const byObjectId = new Map(rows.map(row => [String(row[idField]), row]));
  const byGeoid = new Map(rows.map(row => [row.geoid, row]));
  layer.popupEnabled = true;
  layer.popupTemplate = {
    title: "{county} · {area_type}",
    outFields: [idField, "county", "area_type", "geoid"],
    content: ({graphic}) => {
      const attributes = graphic.attributes || {};
      const oid = attributes[idField] ?? graphic.getObjectId?.();
      const row = byObjectId.get(String(oid)) ?? byGeoid.get(String(attributes.geoid));
      if (row && current === hosted) highlight(row);
      return tractDetails(row);
    }
  };
}

async function connect(signal) {
  await import("https://js.arcgis.com/5.1/");
  const WebMap = await $arcgis.import("@arcgis/core/WebMap.js");
  const webmap = new WebMap({portalItem:{id:WEB_MAP_ID}});
  await webmap.load({signal});
  const layer = webmap.allLayers.find(l => l.type === "feature" &&
    (l.portalItem?.id === LAYER_ID || l.url?.replace(/\/0\/?$/, "") === SERVICE.replace(/\/0$/, "")));
  if (!layer) throw Error("TX origins is missing from the saved map.");
  await layer.load({signal});
  const data = await readHostedLayer(layer, signal);
  data.byOID=new Map(data.rows.map(p=>[String(p[layer.objectIdField]),p]));
  configurePopup(layer, data.rows);
  return {...data, webmap, layer};
}

async function loadSnapshot(file) {
  let data;
  if (file) data = JSON.parse(await file.text());
  else if (byId("snapshot")) data = JSON.parse(byId("snapshot").textContent);
  else {
    if (location.protocol === "file:") throw Error("Select the local data file below.");
    const response = await fetch("./data/tx_origins.geojson");
    if (!response.ok) throw Error("Select the local data file below.");
    data = await response.json();
  }
  return validate(data.features.map(f=>({...f.properties,
    lon:f.geometry.coordinates[0], lat:f.geometry.coordinates[1]})));
}


// Analysis. Filters decide membership. Moving the time limit only reclassifies that group.
const allTools = [...document.querySelectorAll("[data-tool]")];
const state = {limit:30, county:"", area:"", excludeRoad:false, inShape:null, ring:null};
let result, live = false, active = "", toolSequence = 0, toolWidget;
let slider, table, tableOn = false, page = 0, picked = null;
let api, viewLayer, drawings, previousLimit = 0;
const pageSize = 8;
const text = (id, string) => { byId(id).textContent = string; };
const show = (id, yes) => { if (yes) byId(id).removeAttribute("hidden"); else byId(id).setAttribute("hidden",""); };

function calculate(rows, scope) {
  const selected = rows.filter(p =>
    (!scope.county || p.county_id === scope.county) &&
    (!scope.area || p.area_type === scope.area) &&
    (!scope.excludeRoad || p.road_flag === 0) &&
    (!scope.inShape || scope.inShape.has(p.geoid))
  );
  selected.sort((a,b) => b.drive_min - a.drive_min || a.geoid.localeCompare(b.geoid));
  let total = 0, beyond = 0, base = 0;
  for (const p of selected) {
    total += p.women;
    if (p.drive_min > scope.limit) beyond += p.women;
    if (p.drive_min > 30) base += p.women;
  }
  let running = 0, p90 = null;
  // Records are sorted longest first for review. Walk backward for the weighted percentile.
  for (let i=selected.length-1; i>=0; i--) {
    running += selected[i].women;
    if (running * 10 >= 9 * total) {
      p90 = Math.ceil(selected[i].drive_min * 10 - 1e-9) / 10;
      break;
    }
  }
  return {selected, total, beyond, p90, change:beyond-base,
    percent:total ? 100 * beyond / total : null,
    ids:new Set(selected.map(p=>p.geoid))};
}

function showResults() {
  const {selected,total,beyond,change,p90,percent} = result;
  const limit = state.limit;
  const countyName = state.county ? byId("county").selectedOptions[0].textContent : "";
  const label = [state.inShape ? "Selected area" : "",countyName,state.area].filter(Boolean).join(" · ");
  text("scope",label || (state.excludeRoad ? "Texas · Road gap filter" : "Statewide overview"));
  text("time-title",limit);
  text("minutes",limit+" min");
  const counties=new Set(selected.map(p=>p.county_id)).size;
  text("status",fmt(selected.length)+" of "+fmt(current.rows.length)+" origins · "+
    fmt(counties)+" "+
    (counties===1 ? "county" : "counties"));
  byId("status").className="";
  document.querySelector(".numbers").hidden=false;
  show("breakdown",!!total);
  show("all-types",false);
  show("clear-area",!!state.inShape);
  if (!total) {
    text("share","No estimate");
    if (!explainEmptyCounty()) text("explanation","No origins selected. Clear the area or change your filters.");
    return;
  }
  text("share",percent.toFixed(2)+"%");
  const people = document.createElement("b");
  people.textContent = fmt(total)+" women";
  byId("explanation").replaceChildren("of the estimated ",people,
    " ages 15–44 in this selection live in tracts with a modeled drive over "+limit+" minutes.");
  byId("portion").style.width=percent+"%";
  text("within-label",limit+" minutes or less");
  text("beyond-label","Over "+limit+" minutes");
  text("within",fmt(total-beyond));
  text("beyond",fmt(beyond));
  text("p90",p90.toFixed(1)+" min");
  text("delta",change > 0 ? "+"+fmt(change) : (change < 0 ? "−"+fmt(-change) : "0"));
}

function syncLimit() {
  byId("limit").value=state.limit;
  if (slider && slider.values?.[0] !== state.limit) slider.values=[state.limit];
  byId("less").disabled=state.limit<=5;
  byId("more").disabled=state.limit>=90;
  text("minutes",state.limit+" min");
}
function setLimit(value) {
  const n=Number(value);
  if (!Number.isFinite(n) || n%5 !== 0 || n<5 || n>90) return;
  const changed=state.limit!==n;
  state.limit=n;
  syncLimit();
  if (current && changed) refresh(false);
}

async function addSlider() {
  if (slider || !customElements.get("arcgis-slider")) return;
  const control=document.createElement("arcgis-slider");
  control.setAttribute("aria-label","Drive-time limit in minutes");
  Object.assign(control,{min:5,max:90,steps:5,values:[state.limit],showRangeLabels:false,
    valueLabelsDisplay:"hidden",precision:0});
  control.style.visibility="hidden";
  byId("track").append(control);
  try {
    await control.componentOnReady();
    slider=control;
    syncLimit();
    control.addEventListener("arcgisInput",()=>text("minutes",control.values[0]+" min"));
    control.addEventListener("arcgisChange",()=>setLimit(control.values[0]));
    show("limit",false);
    control.style.visibility="visible";
  } catch { control.remove(); }
}

function refresh(selectionChanged=true) {
  result=calculate(current.rows,state);
  if (selectionChanged) {
    page=0;
    clearPoint();
    if (active==="coords" || active==="measure") stopTool();
  }
  showResults();
  if (selectionChanged) {syncCounties();syncCountyText();}
  if (live) updateMap(selectionChanged);
  else updatePlot(selectionChanged);
  updateTable(selectionChanged);
}
function setFilters(event) {
  state.county=byId("county").value;
  state.area=byId("area").value;
  state.excludeRoad=byId("road").checked;
  refresh();
  if (event.target.id==="county") frameCounty();
}
function initFilters() {
  byId("county").value=state.county="";
  byId("area").value=state.area="";
  byId("road").checked=state.excludeRoad=false;
  state.inShape=null;
  state.ring=null;
  state.limit=30;
  syncLimit();
}
function resetAll() {
  stopTool();
  drawings?.removeAll();
  initFilters();
  refresh();
  fitTexas();
}

// County boundaries are a display layer. All statistics still use each record's county_id.
// Each shared border is drawn once. In a ring, a negative reference means traverse
// the corresponding arc in reverse, so neighboring outlines use exactly the same points.
const countyData = typeof TX_COUNTIES === "undefined" ? null : TX_COUNTIES;
const countyToggle = byId("county-toggle");
let countyLines, countyAccent, svgCountyID = null, mapCountyID = null;
function countyRings(id) {
  const county=countyData?.counties[id];
  if (!county) return [];
  return county.rings.map(refs=>{
    const ring=[];
    for (const ref of refs) {
      const path=ref<0 ? countyData.arcs[~ref].slice().reverse() : countyData.arcs[ref];
      for (let i=ring.length ? 1 : 0;i<path.length;i++) ring.push(path[i]);
    }
    return ring;
  });
}

// The outline and the ArcGIS map use the same WGS 84 boundaries.
function pathString(segments,closed) {
  return segments.map(points=>"M"+points.map(p=>{
    const [x,y]=projectPair(p);
    return x.toFixed(5)+","+y.toFixed(5);
  }).join(" ")+(closed?"Z":"")).join("");
}
// Edges used once form the state perimeter. Render it with a consistent line width at any zoom.
function drawPerimeter() {
  if (byId("texas-edge").hasAttribute("d")) return;
  const uses=new Uint8Array(countyData.arcs.length);
  for (const county of Object.values(countyData.counties)) {
    for (const ring of county.rings) {
      for (const ref of ring) uses[ref<0 ? ~ref : ref]++;
    }
  }
  byId("texas-edge").setAttribute("d",pathString(countyData.arcs.filter((_,i)=>uses[i]===1),false));
}
function drawCountyOverlay(id) {
  const lines=byId("county-lines");
  if (!lines.hasAttribute("d")) lines.setAttribute("d",pathString(countyData.arcs,false));
  if (id===svgCountyID) return;
  svgCountyID=id;
  const selected=byId("county-focus");
  if (id) selected.setAttribute("d",pathString(countyRings(id),true));
  else selected.removeAttribute("d");
}

// A graphics layer at index 0 puts the lines above the basemap and below tract symbols.
// These graphics have no pop-up template. County outlines never replace the tract pop-up.
function makeCountyLayer(sr) {
  const toMap=([lon,lat])=>sr.isWebMercator ? api.wm.lngLatToXY(lon,lat) : [lon,lat];
  const geometry={type:"polyline",spatialReference:sr,paths:countyData.arcs.map(line=>line.map(toMap))};
  const border=new api.Graphic({geometry,symbol:{
    type:"simple-line",color:[64,93,100,0.61],width:0.72,join:"round",cap:"round"
  }});
  return new api.GraphicsLayer({title:"Texas county borders · Census 2022",listMode:"hide",
    graphics:[border],visible:countyToggle.checked});
}
function makeCountyHighlight(id,sr) {
  const toMap=([lon,lat])=>sr.isWebMercator ? api.wm.lngLatToXY(lon,lat) : [lon,lat];
  const rings=countyRings(id).map(ring=>ring.map(toMap));
  return new api.Graphic({geometry:new api.Polygon({rings,spatialReference:sr}),
    symbol:{type:"simple-fill",color:[0,110,105,0.055],
      outline:{color:[0,100,96,0.98],width:1.95,join:"round"}}});
}
function syncCounties() {
  if (!countyData) return;
  if (!live) drawPerimeter();
  const enabled=countyToggle.checked;
  show("county-overlay",enabled);
  if (countyLines) countyLines.visible=enabled;
  if (!enabled) return;
  if (!live) {drawCountyOverlay(state.county);return;}
  try {
    const sr=mapElement.view.spatialReference;
    if (!countyLines) {
      countyLines=makeCountyLayer(sr);
      hosted.webmap.add(countyLines,0);
    }
    if (mapCountyID===state.county) return;
    if (countyAccent) countyLines.remove(countyAccent);
    countyAccent=state.county ? makeCountyHighlight(state.county,sr) : null;
    if (countyAccent) countyLines.add(countyAccent);
    mapCountyID=state.county;
  } catch (error) {
    console.warn("County borders could not be drawn.",error);
    text("detail","County borders are available on the Local map. Tract results are unchanged.");
  }
}
function explainEmptyCounty() {
  if (!state.county || !state.area) return false;
  const rows=current.rows.filter(row=>row.county_id===state.county);
  if (!rows.length || rows.some(row=>row.area_type===state.area)) return false;
  const areas=[...new Set(rows.map(p=>p.area_type))].sort();
  const county=rows[0].county, n=fmt(rows.length);
  const message=areas.length===1 ?
    (rows.length===1 ? "The only tract origin in "+county+" is classified as "+areas[0]+"." :
      "All "+n+" tract origins in "+county+" are classified as "+areas[0]+".") :
    county+" has no "+state.area+" origins in this dataset. Available area types include "+areas.join(", ")+".";
  text("explanation",message);
  text("status","0 of "+n+" origins match the selected area type.");
  show("all-types",true);
  return true;
}
byId("all-types").onclick=()=>{
  byId("area").value="";
  byId("area").dispatchEvent(new Event("change"));
  byId("area").focus({preventScroll:true});
};
countyToggle.onchange=syncCounties;
if (!countyData) {
  countyToggle.checked=false;
  countyToggle.disabled=true;
  text("border-label","County borders unavailable");
}

// Use a label point inside the county, independent of the active tract filters.
let countyNames;
function countyLabelInfo(id=state.county) {
  const county=countyData?.counties[id];
  if (!county?.label) return null;
  return {name:county.name, position:county.label};
}

function countyTextGraphic(label,sr) {
  const [lon,lat]=label.position;
  const [x,y]=sr.isWebMercator ? api.wm.lngLatToXY(lon,lat) : [lon,lat];
  return new api.Graphic({
    geometry:new api.Point({x,y,spatialReference:sr}),
    symbol:{type:"text",text:label.name,color:"#004e4e",
      horizontalAlignment:"center",verticalAlignment:"middle",
      haloColor:"#ffffff",haloSize:2,
      font:{family:"Arial",size:12,weight:"bold"}}
  });
}
function syncCountyText() {
  if (!live || !countyNames) return;
  const label=countyLabelInfo();
  countyNames.removeAll();
  if (label) countyNames.add(countyTextGraphic(label,mapElement.view.spatialReference));
}

// Counteract the SVG viewBox zoom to keep type the same size on screen.
// A white halo preserves contrast without covering a rectangle of tract markers.
function drawLocalCountyText() {
  if (live) return;
  const title=byId("county-name");
  const label=countyLabelInfo();
  title.textContent=label?.name || "";
  if (!label) return;
  const matrix=plot.getScreenCTM();
  if (!matrix || !matrix.a || !matrix.d) return;
  const [x,y]=projectPair(label.position);
  const box=plot.getBoundingClientRect();
  title.setAttribute("font-size",box.width<450 ? 14 : 16);
  const margin=title.getComputedTextLength()/2+7;
  const px=Math.max(box.left+margin,Math.min(box.right-margin,matrix.a*x+matrix.e));
  const py=Math.max(box.top+15,Math.min(box.bottom-15,matrix.d*y+matrix.f));
  const centerX=(px-matrix.e)/matrix.a, centerY=(py-matrix.f)/matrix.d;
  title.setAttribute("transform","translate("+centerX+" "+centerY+") scale("+(1/matrix.a)+")");
}

// ArcGIS 5.1. Keep user drawings and county labels off the hosted layer.
async function loadGeometry() {
  if (api) return;
  const names=["layers/GraphicsLayer","Graphic","geometry/Point","geometry/Polygon",
    "geometry/support/webMercatorUtils","geometry/operators/intersectsOperator","renderers/UniqueValueRenderer"];
  const classes=await Promise.all(names.map(name=>$arcgis.import("@arcgis/core/"+name+".js")));
  const [GraphicsLayer,Graphic,Point,Polygon,wm,intersects,Renderer]=classes;
  api={GraphicsLayer,Graphic,Point,Polygon,wm,intersects,Renderer};
}
function projected(x,y) {
  const sr=mapElement.view.spatialReference;
  if (sr.isWGS84) return [x,y];
  if (sr.isWebMercator) return api.wm.lngLatToXY(x,y);
  throw Error("Use Web Mercator or WGS 84 for this web map.");
}
function pointFor(row) {
  const [x,y]=projected(row.lon,row.lat);
  return new api.Point({x,y,spatialReference:mapElement.view.spatialReference});
}
function polygonFor(ring) {
  return new api.Polygon({rings:[ring.map(([x,y])=>projected(x,y))],
    spatialReference:mapElement.view.spatialReference});
}
function updateMap(newSelection) {
  const layer=hosted.layer;
  if (previousLimit!==state.limit) {
    const marker=(style,color)=>({type:"simple-marker",style,color,size:4,
      outline:{color:[255,255,255,0.33],width:0.35}});
    // Validated numeric limits only. band30 remains the saved baseline in ArcGIS Online.
    layer.renderer=new api.Renderer({
      valueExpression:"IIF($feature.drive_min > "+state.limit+", 'Beyond', 'Within')",
      uniqueValueInfos:[
        {value:"Within",label:state.limit+" minutes or less",symbol:marker("triangle","#4f81bd")},
        {value:"Beyond",label:"Over "+state.limit+" minutes",symbol:marker("diamond","#f00e12")}
      ],
      visualVariables:[{type:"size",valueExpression:"$view.scale",stops:[
        {value:36000,size:10},{value:288895,size:8},{value:2311162,size:4},{value:18489298,size:2}
      ]}]
    });
    previousLimit=state.limit;
  }
  if (newSelection) {
    const ids=result.selected.map(p=>p[layer.objectIdField]);
    viewLayer.filter=ids.length===current.rows.length ? null :
      (ids.length ? {objectIds:ids} : {where:"1=0"});
  }
}

async function setupMap(id) {
  const gl=document.createElement("canvas").getContext("webgl2");
  if (!gl) return false;
  gl.getExtension("WEBGL_lose_context")?.loseContext();
  await Promise.all([loadGeometry(),customElements.whenDefined("arcgis-map")]);
  if (request!==id) return false;
  if (!mapElement) {
    drawings=new api.GraphicsLayer({title:"Study area",listMode:"hide"});
    countyNames=new api.GraphicsLayer({title:"Selected county name",listMode:"hide"});
    hosted.webmap.addMany([countyNames,drawings]);
    mapElement=document.importNode(byId("map-template").content.firstElementChild,true);
    mapElement.map=hosted.webmap;
    byId("gis").replaceChildren(mapElement);
  }
  show("plot",false);
  show("gis",true);
  await mapElement.viewOnReady();
  if (request!==id) return false;
  const view=mapElement.view;
  view.constraints.snapToZoom=false;
  view.constraints.rotationEnabled=false;
  viewLayer=await view.whenLayerView(hosted.layer);
  if (request!==id) return false;
  if (!hosted.points) {
    hosted.points=new Map(hosted.rows.map(p=>[p.geoid,pointFor(p)]));
    view.on("click",async event=>{
      if (!live || active!=="coords") return;
      const seq=toolSequence;
      const hit=await view.hitTest(event,{include:[hosted.layer]});
      if (seq!==toolSequence || !toolWidget) return;
      const feature=hit.results.find(r=>r.graphic?.layer===hosted.layer)?.graphic;
      const row=feature && hosted.byOID.get(String(feature.attributes[hosted.layer.objectIdField]));
      const location=feature?.geometry || event.mapPoint;
      toolWidget.currentLocation=location;
      if (row) {highlight(row); showCoordinates(row);}
      else {show("reading",true);text("reading","Map position only. Click an origin for tract coordinates.");}
    });
  }
  return true;
}

function fitTexas() {
  if (live) {
    mapElement.view.goTo(hosted.layer.fullExtent.clone().expand(1.1),{animate:false}).catch(()=>{});
  } else {
    setFrame(null);
    updatePlot(true);
  }
}
// Frame a county for inspection. Membership always comes from county_id.
function frameCounty() {
  if (state.inShape && !state.county) return;
  if (!state.county) {fitTexas();return;}
  const rows=current.rows.filter(p=>p.county_id===state.county);
  if (!rows.length) return;
  // Include the full county and any assigned origins beyond the generalized boundary.
  const xs=rows.map(p=>p.lon),ys=rows.map(p=>p.lat);
  for (const ring of countyRings(state.county)) {
    for (const [x,y] of ring) {xs.push(x);ys.push(y);}
  }
  const padX=xs.length>rows.length ? 0.001 : 0.065;
  const padY=ys.length>rows.length ? 0.001 : 0.055;
  const rect=box([Math.min(...xs)-padX,Math.min(...ys)-padY],
    [Math.max(...xs)+padX,Math.max(...ys)+padY]);
  rect.push(rect[0]);
  if (live) {
    mapElement.view.goTo(polygonFor(rect).extent.expand(1.25),{animate:false}).catch(()=>{});
  } else {
    setFrame(rect);
    updatePlot();
  }
}
function closeMapPopup() {
  if (mapElement?.view?.ready) mapElement.closePopup().catch(()=>{});
}
function clearPoint() {
  show("tract-card",false);
  byId("focus").setAttribute("visibility","hidden");
  closeMapPopup();
  highlight(null);
}
function showCard(p) {
  if (live) return;
  const [x,y]=xy(p);
  const frame=byId("plot").viewBox.baseVal;
  const card=byId("tract-card");
  card.classList.toggle("top", y > frame.y+frame.height/2);
  card.classList.toggle("right", x < frame.x+frame.width/2);
  text("tract-heading",p.county+" · "+p.area_type);
  byId("tract-body").replaceChildren(tractDetails(p));
  const ring=byId("focus");
  ring.setAttribute("transform","translate("+x+" "+y+") scale("+markerScale+")");
  ring.setAttribute("visibility","visible");
  show("tract-card",true);
  highlight(p);
}

const selectionSymbol={type:"simple-fill",color:[0,110,105,0.06],
  outline:{color:"#006e69",width:2,style:"dash"}};
function showBoundary() {
  if (!live) return;
  drawings.removeAll();
  if (state.ring) drawings.add(new api.Graphic({geometry:polygonFor(state.ring),symbol:selectionSymbol}));
}

function applyGeometry(geometry) {
  // Use projected points and the actual sketch in the same spatial reference.
  if (!geometry || !live) return;
  const geom=geometry.type==="extent" ? api.Polygon.fromExtent(geometry) : geometry;
  if (geom.type!=="polygon" || !geom.rings[0]?.length) return;
  state.inShape=new Set();
  for (const [id,point] of hosted.points) {
    if (api.intersects.execute(geom,point)) state.inShape.add(id);
  }
  state.ring=geom.rings[0].map(([x,y])=>geom.spatialReference.isWebMercator ?
    api.wm.xyToLngLat(x,y) : [x,y]);
  refresh();
  text("task-hint","Area applied. Edit the shape, draw a new one, or choose Done to inspect tracts.");
}
function removeArea() {
  stopTool();
  drawings?.removeAll();
  state.ring=null;
  state.inShape=null;
  refresh();
  if (!live) fitTexas();
}

// Mount only the active tool. Removing a component releases its map interaction.
function stopTool() {
  toolSequence++;
  const old=active;
  active="";
  const widget=toolWidget;
  toolWidget=null;
  if (widget) {
    if (old==="measure") widget.clear().catch(()=>{});
    if (old==="sketch") widget.cancel().catch(()=>{});
    widget.remove();
  }
  if (mapElement) mapElement.popupDisabled=false;
  allTools.forEach(b=>b.setAttribute("aria-pressed","false"));
  show("task",false);
  show("reading",false);
  show("shape-buttons",false);
  byId("plot").classList.remove("active");
  resetDrawing();
}
async function startTool(tool) {
  const toggle=active===tool;
  stopTool();
  if (toggle) return;
  active=tool;
  const seq=toolSequence;
  clearPoint();
  allTools.forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.tool===active)));
  show("task",true);
  text("task-title",{sketch:"Select tract origins",measure:"Distance between origins",coords:"Tract origin coordinates"}[tool]);
  text("task-hint",{
    sketch:"Choose a rectangle or polygon. Draw around the origins to include.",
    measure:"Click to start and double-click to finish. This measures separation in km, not driving time.",
    coords:"Click a tract origin for decimal degrees and degrees, minutes and seconds."
  }[tool]);
  if (!live) {
    byId("plot").classList.add("active");
    if (tool==="sketch") {show("shape-buttons",true); chooseShape("rectangle");}
    if (tool==="measure") text("task-hint","Choose two points. The distance in km is the straight-line separation between them.");
    return;
  }
  mapElement.popupDisabled=true;
  const tag={sketch:"arcgis-sketch",measure:"arcgis-distance-measurement-2d",coords:"arcgis-coordinate-conversion"}[tool];
  try {
    await customElements.whenDefined(tag);
    if (seq!==toolSequence) return;
    const widget=toolWidget=document.createElement(tag);
    widget.setAttribute("reference-element","tx");
    if (tool==="sketch") {
      Object.assign(widget,{
        defaultGraphicsLayerDisabled:true, layer:drawings, availableCreateTools:["rectangle","polygon"],creationMode:"single",
        hideSettingsMenu:true,hideDuplicateButton:true,hideUndoRedoMenu:true,
        hideCreateToolsPoint:true,hideCreateToolsPolyline:true,hideCreateToolsCircle:true,
        hideSelectionToolsRectangleSelection:true,hideSelectionToolsLassoSelection:true,
        polygonSymbol:selectionSymbol
      });
      widget.addEventListener("arcgisCreate",e=>{
        if (seq!==toolSequence || e.detail.state!=="complete") return;
        const g=e.detail.graphic;
        const old=drawings.graphics.toArray().filter(item=>item!==g);
        if (old.length) drawings.removeMany(old);
        applyGeometry(g.geometry);
      });
      widget.addEventListener("arcgisUpdate",e=>{
        if (seq===toolSequence && e.detail.state==="complete" && !e.detail.aborted)
          applyGeometry(e.detail.graphics[0]?.geometry);
      });
      widget.addEventListener("arcgisDelete",()=>{if (seq===toolSequence) removeArea();});
    } else if (tool==="measure") {
      widget.unit="kilometers";
      widget.unitOptions=["kilometers"];
    } else {
      widget.mode="capture";
      widget.conversions=["dd","dms"];
      widget.expanded=true;
    }
    byId("tools").replaceChildren(widget);
    await widget.componentOnReady();
    if (seq===toolSequence && tool==="measure") await widget.start();
  } catch(error) {
    if (seq===toolSequence) {
      console.warn(error);
      stopTool();
      text("detail","This map tool could not start. Try it on the Local map.");
    }
  }
}

// The local view uses the same rows and summary. Its SVG outline works without WebGL.
const plot=byId("plot");
let markerScale=1, vertices=[], shapeType="rectangle", anchor=null;
const xy=({lon,lat})=>[50+(lon+106.65)*62,40+(36.51-lat)*73];
const projectPair=([lon,lat])=>xy({lon,lat});
const inverse=([x,y])=>[(x-50)/62-106.65,36.51-(y-40)/73];
function svg(tag,attrs) {
  const node=document.createElementNS("http://www.w3.org/2000/svg",tag);
  for (const [key,value] of Object.entries(attrs)) node.setAttribute(key,value);
  return node;
}
function setFrame(ring) {
  let frame=[0,0,900,880];
  if (ring) {
    const points=ring.map(projectPair);
    const xs=points.map(p=>p[0]),ys=points.map(p=>p[1]);
    const dx=Math.max(...xs)-Math.min(...xs),dy=Math.max(...ys)-Math.min(...ys);
    frame=[Math.min(...xs)-dx*.22,Math.min(...ys)-dy*.35,dx*1.44,dy*1.7];
  }
  plot.setAttribute("viewBox",frame.join(" "));
  markerScale=Math.max(frame[2]/900,frame[3]/880)*(ring ? 1.85:1);
  byId("focus").setAttribute("visibility","hidden");
}
function updatePlot() {
  const shapes=document.createDocumentFragment();
  const frame=plot.viewBox.baseVal;
  for (const p of result.selected) {
    const [x,y]=xy(p);
    if (x<frame.x || y<frame.y || x>frame.x+frame.width || y>frame.y+frame.height) continue;
    const far=p.drive_min>state.limit;
    shapes.append(svg("path",{"data-geoid":p.geoid,transform:"translate("+x+" "+y+") scale("+markerScale+")",
      fill:far?"#f00e12":"#4f81bd",opacity:far?".94":".78",d:far?"M0 -5L5 0L0 5L-5 0Z":"M0 -4L4 3L-4 3Z"}));
  }
  byId("dots").replaceChildren(shapes);
  drawLocalCountyText();
  byId("region").replaceChildren();
  if (state.ring) drawLine(state.ring.map(projectPair),"region",true);
}
function drawLine(points,id="sketch",closed=false) {
  const line=svg(closed?"polygon":"polyline",{points:points.map(p=>p.join(",")).join(" "),
    fill:closed?"rgba(0,110,105,.08)":"none",stroke:"#006e69","stroke-width":2,
    "vector-effect":"non-scaling-stroke","stroke-dasharray":closed?"6 3":"none"});
  byId(id).replaceChildren(line);
  if (id==="sketch") for(const [x,y] of points) byId(id).append(svg("circle",{cx:x,cy:y,r:4*markerScale,fill:"#132f37"}));
}
function inside(x,y,ring) {
  let hit=false;
  for (let i=0,j=ring.length-1;i<ring.length;j=i++) {
    const [a,b]=ring[i], [c,d]=ring[j];
    const cross=(x-a)*(d-b)-(y-b)*(c-a);
    if (Math.abs(cross)<1e-12 && x>=Math.min(a,c) && x<=Math.max(a,c) &&
        y>=Math.min(b,d) && y<=Math.max(b,d)) return true;
    if ((b>y)!==(d>y) && x<(c-a)*(y-b)/(d-b)+a) hit=!hit;
  }
  return hit;
}
function idsInRing(ring) {
  return new Set(current.rows.filter(p=>inside(p.lon,p.lat,ring)).map(p=>p.geoid));
}
function useDrawing(points) {
  if (points.length<3) return;
  state.ring=[...points,points[0]].map(inverse);
  state.inShape=idsInRing(state.ring);
  stopTool();
  refresh();
}
function resetDrawing() {
  byId("sketch").replaceChildren();
  vertices=[];
  anchor=null;
  byId("finish").disabled=true;
}
function chooseShape(type) {
  resetDrawing();
  shapeType=type;
  const rectangle=type==="rectangle";
  show("finish",!rectangle);
  byId("rect").setAttribute("aria-pressed",String(rectangle));
  byId("poly").setAttribute("aria-pressed",String(!rectangle));
  text("task-hint",rectangle ? "Drag a box around the origins you want to include." :
    "Click at least three corners, then choose Finish polygon.");
}
function position(event) {
  const p=new DOMPoint(event.clientX,event.clientY).matrixTransform(plot.getScreenCTM().inverse());
  return [p.x,p.y];
}
function box([x,y],[u,v]) {
  return [[x,y],[x,v],[u,v],[u,y]];
}
function km(a,b) {
  const rad=Math.PI/180;
  const h=Math.sin((a[1]-b[1])*rad/2)**2+Math.cos(a[1]*rad)*Math.cos(b[1]*rad)*Math.sin((a[0]-b[0])*rad/2)**2;
  return 12742.0176*Math.asin(Math.sqrt(Math.min(1,h)));
}
function dms(n,positive,negative) {
  const s=Math.round(Math.abs(n)*36000);
  return Math.floor(s/36000)+"° "+Math.floor((s%36000)/600)+"′ "+((s%600)/10).toFixed(1)+"″ "+(n<0 ? negative:positive);
}
function showCoordinates(p) {
  show("reading",true);
  text("reading","Tract origin "+p.geoid+" · "+p.lat.toFixed(6)+", "+p.lon.toFixed(6)+
    " · "+dms(p.lat,"N","S")+"  "+dms(p.lon,"E","W"));
}
plot.addEventListener("pointerdown",event=>{
  if (live || active!=="sketch" || shapeType!=="rectangle" || event.button!==0) return;
  plot.setPointerCapture(event.pointerId);
  anchor=position(event);
});
plot.addEventListener("pointermove",event=>{
  if (!live && anchor) drawLine(box(anchor,position(event)),"sketch",true);
});
plot.addEventListener("pointerup",event=>{
  if (!anchor) return;
  const end=position(event),start=anchor;
  anchor=null;
  if (Math.abs(end[0]-start[0])<3*markerScale || Math.abs(end[1]-start[1])<3*markerScale) {
    resetDrawing();return;
  }
  useDrawing(box(start,end));
});
plot.addEventListener("pointercancel",resetDrawing);
plot.addEventListener("click",event=>{
  if (!current || live) return;
  const p=current.lookup.get(event.target.dataset.geoid);
  if (active==="sketch") {
    if (shapeType==="polygon") {
      vertices.push(position(event));
      drawLine(vertices);
      byId("finish").disabled=vertices.length<3;
    }
  } else if (active==="coords") {
    if (p) {showCoordinates(p);showCard(p);}
    else text("task-hint","Select a colored origin marker. The background has no tract ID.");
  } else if (active==="measure") {
    if (vertices.length===2) resetDrawing();
    vertices.push(p?xy(p):position(event));
    drawLine(vertices);
    show("reading",true);
    text("reading",vertices.length<2 ? "Choose the second point." :
      km(inverse(vertices[0]),inverse(vertices[1])).toFixed(2)+" km apart · Click to start again.");
  } else if (p) showCard(p);
  else clearPoint();
});

// Review. The standard HTML view keeps the Census code as text and shows the live classification.
// The optional ArcGIS table reads the source layer and follows the exact same object IDs.
function highlight(row) {
  picked=row;
  for (const item of byId("rows").children) item.classList.toggle("active",item.dataset.geoid===row?.geoid);
  if (table) {
    table.highlightIds.removeAll();
    if (row && current===hosted) table.highlightIds.add(row[hosted.layer.objectIdField]);
  }
}
function renderRows() {
  const n=result.selected.length;
  page=Math.min(Math.max(0,Math.ceil(n/pageSize)-1),page);
  const start=page*pageSize;
  const fragment=document.createDocumentFragment();
  for (const p of result.selected.slice(start,start+pageSize)) {
    const line=document.createElement("tr");
    line.dataset.geoid=p.geoid;
    if (p.geoid===picked?.geoid) line.className="active";
    const button=document.createElement("button");
    button.textContent=p.geoid;
    button.title="Show "+p.county+" tract on map";
    button.onclick=()=>inspectRow(p);
    line.insertCell().append(button);
    const far=p.drive_min>state.limit;
    for (const value of [p.county,p.area_type,fmt(p.women),p.drive_min.toFixed(2)+" min",
      far?"Yes":"No",flagText(p.road_flag),flagText(p.out_flag)]) line.insertCell().textContent=value;
    if (far) line.cells[5].className="far";
    fragment.append(line);
  }
  byId("rows").replaceChildren(fragment);
  text("class-header","Over "+state.limit+" min?");
  text("page",n ? fmt(start+1)+"–"+fmt(Math.min(start+pageSize,n))+" of "+fmt(n) : "");
  byId("prev").disabled=page===0;
  byId("next").disabled=start+pageSize>=n;
}
function updateTable(changed) {
  const n=result.selected.length;
  const online=current===hosted && !!hosted;
  show("records",true);
  show("table-switch",online && !!n);
  text("row-count",fmt(n));
  byId("csv").disabled=!n;
  if (!n || !online) tableOn=false;
  if (table && online && n && changed) {
    // An empty objectIds collection means all rows. Hide the component for zero matches.
    table.objectIds=n===current.rows.length?[]:result.selected.map(p=>p[hosted.layer.objectIdField]);
  }
  show("plain",n>0 && !tableOn);
  show("sdk-table",tableOn && n>0);
  text("table-switch",tableOn ? "Analysis table" : "ArcGIS table");
  text("table-tip",!n ? (byId("all-types").hidden ? "No origins selected. Clear the area or change your filters." : byId("explanation").textContent) :
    tableOn ? "Hosted attributes for this selection. Use Analysis table to see which tracts exceed the current limit." :
    "Longest drives first. Select a tract ID to locate its origin. Classifications use the original drive times before rounding.");
  renderRows();
}
async function switchTable() {
  if (tableOn) {tableOn=false;updateTable(false);return;}
  const control=byId("table-switch");
  control.disabled=true;
  try {
    if (!table) {
      await customElements.whenDefined("arcgis-feature-table");
      if (current!==hosted || !result.total) return;
      table=document.createElement("arcgis-feature-table");
      table.layer=hosted.layer;
      table.editingEnabled=false;
      table.filterBySelectionEnabled=false;
      table.hideMenu=true;
      table.hideColumnVisibilityMenu=true;
      table.tableTemplate={columnTemplates:[
        ["geoid","Tract ID"],["county","County"],["area_type","Area type"],["women","Women 15–44"],
        ["drive_min","Drive time (min)"],["road_flag","Road gap > 1 km"],["out_flag","Origin outside tract"]
      ].map(([fieldName,label])=>({
        type:"field",fieldName,label,
        initialWidth:({geoid:140,county:166,area_type:155,women:140,drive_min:152,road_flag:159,out_flag:165})[fieldName],
        formatFunction:({feature,value})=>{
          const a=feature?.attributes;
          const p=hosted.byOID?.get(String(a?.[hosted.layer.objectIdField]));
          const raw=p?.[fieldName] ?? a?.[fieldName] ?? value;
          if (fieldName==="geoid") return String(raw).replaceAll(",","");
          if (fieldName==="drive_min") return Number(raw).toFixed(2);
          if (fieldName==="women") return fmt(Number(raw));
          if (fieldName==="road_flag" || fieldName==="out_flag") return flagText(raw);
          return String(raw);
        }
      }))};
      table.objectIds=result.selected.length===current.rows.length ? [] :
        result.selected.map(p=>p[hosted.layer.objectIdField]);
      byId("sdk-table").replaceChildren(table);
      show("sdk-table",true);
      await table.componentOnReady();
    }
    tableOn=true;
    updateTable(true);
    highlight(picked);
  } catch(error) {
    console.warn(error);
    table?.remove();table=null;tableOn=false;
    updateTable(false);
    text("table-tip","The hosted table could not open. The analysis table below contains the selected records.");
  } finally {control.disabled=false;}
}
async function inspectRow(p) {
  stopTool();
  clearPoint();
  document.querySelector(".viewer").scrollIntoView({block:"center"});
  if (!live) {showCard(p);return;}
  const id=request;
  const layer=hosted.layer;
  try {
    const {features}=await layer.queryFeatures({objectIds:[p[layer.objectIdField]],outFields:["*"],
      returnGeometry:true,outSpatialReference:mapElement.view.spatialReference});
    if (id!==request || !result.ids.has(p.geoid)) return;
    const point=features[0];
    point.popupTemplate=layer.popupTemplate;
    await mapElement.view.goTo({target:point.geometry,zoom:11},{animate:false});
    if (id!==request || !result.ids.has(p.geoid)) return;
    await mapElement.openPopup({features:[point],location:point.geometry});
    highlight(p);
  } catch { text("detail","Could not open the point. Select it directly on the map."); }
}
function exportRows() {
  if (!result?.total) return;
  const fields=["geoid","county_id","county","area_type","women","drive_min","gap_m","road_flag","out_flag","lon","lat","limit_min","over_limit"];
  const escape=v=>'"'+String(v).replaceAll('"','""')+'"';
  const data=result.selected.map(p=>[...fields.slice(0,-2).map(f=>p[f]),state.limit,Number(p.drive_min>state.limit)].map(escape).join(","));
  const csv=[fields.join(","),...data].join("\r\n");
  const a=document.createElement("a");
  a.href=URL.createObjectURL(new Blob([csv],{type:"text/csv;charset=utf-8"}));
  a.download="Texas_origins_"+state.limit+"min_"+result.selected.length+".csv";
  a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),2000);
}

// Startup. Keep the analysis usable if the service, SDK or basemap cannot load.
function enableInputs(on) {
  byId("inputs").disabled=!on;
  for (const b of allTools) b.disabled=!on;
  byId("reset").disabled=!on;
  if (slider) slider.disabled=!on;
}
function switchSource(online) {
  const id=++request;
  pending?.abort();
  stopTool();
  clearPoint();
  enableInputs(false);
  show("manual",false);
  show("records",false);
  byId("online").setAttribute("aria-pressed",String(online));
  byId("local").setAttribute("aria-pressed",String(!online));
  byId("online").disabled=online;
  tableOn=false;
  return id;
}
function activate(data,hasMap,message) {
  current=data;
  live=hasMap;
  if (!data.lookup) data.lookup=new Map(data.rows.map(p=>[p.geoid,p]));
  if (byId("county").options.length===1) {
    const counties=new Map(data.rows.map(p=>[p.county_id,p.county]));
    for (const [code,name] of [...counties].sort((a,b)=>a[1].localeCompare(b[1]))) {
      byId("county").add(new Option(name,code));
    }
  }
  text("source",data===hosted?hosted.webmap.portalItem.title+" · Hosted layer":"Local snapshot · Texas");
  text("detail",message);
  byId("online").disabled=false;
  show("gis",live);
  show("plot",!live);
  enableInputs(true);
  syncLimit();
  if (live) {
    showBoundary();
    fitTexas();
  } else setFrame(null);
  refresh();
  if (state.county) frameCounty();
  if (data===hosted) addSlider();
}
async function localView(file,reason) {
  const id=switchSource(false);
  text("detail","Reading the local snapshot…");
  try {
    const data=file || !backup ? await loadSnapshot(file) : backup;
    if (id!==request) return;
    backup=data;
    activate(data,false,reason || "Select a tract origin or choose a map tool.");
  } catch(error) {
    if (id!==request) return;
    console.warn(error);
    show("manual",true);
    show("gis",false);
    show("plot",true);
    byId("dots").replaceChildren();
    byId("region").replaceChildren();
    text("status","Choose the local tract data.");
    text("source","Local snapshot");
    text("detail","Select the project GeoJSON or reconnect to ArcGIS 5.1.");
    byId("status").className="error";
    current=null;live=false;
    document.querySelector(".numbers").hidden=true;
  }
}
async function onlineView() {
  const id=switchSource(true);
  text("detail","Connecting to Texas Provider Travel Time - NM…");
  const controller=pending=new AbortController();
  let timer;
  try {
    const timeout=new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(Error("Map connection timed out.")),55000);
    });
    if (!hosted) {
      const data=await Promise.race([connect(controller.signal),timeout]);
      if (id!==request) return;
      hosted=data;
    }
    text("detail","Opening the saved Web Map…");
    const hasMap=await Promise.race([setupMap(id),timeout]);
    if (id!==request) return;
    activate(hosted,hasMap,hasMap?"Select a tract origin or choose a map tool." :
      "WebGL 2 unavailable. Hosted points are shown on the Texas outline with local tools.");
  } catch(error) {
    if (id!==request) return;
    console.warn(error);
    controller.abort();
    if (hosted) activate(hosted,false,"Basemap unavailable. The Texas outline uses hosted data and local tools.");
    else await localView(null,"ArcGIS could not load. Using the local snapshot. Select ArcGIS 5.1 to retry.");
  } finally {clearTimeout(timer);}
}

byId("local").onclick=()=>localView();
byId("online").onclick=onlineView;
byId("pick").onchange=e=>localView(e.target.files[0]);
byId("notes").onclick=()=>document.querySelector("dialog").showModal();
byId("clear").onclick=clearPoint;
byId("reset").onclick=fitTexas;
byId("reset-all").onclick=resetAll;
byId("clear-area").onclick=removeArea;
byId("county").onchange=byId("area").onchange=byId("road").onchange=setFilters;
byId("limit").oninput=e=>setLimit(e.target.value);
byId("less").onclick=()=>setLimit(state.limit-5);
byId("more").onclick=()=>setLimit(state.limit+5);
for (const b of allTools) b.onclick=()=>startTool(b.dataset.tool);
byId("done").onclick=stopTool;
byId("rect").onclick=()=>chooseShape("rectangle");
byId("poly").onclick=()=>chooseShape("polygon");
byId("finish").onclick=()=>useDrawing(vertices);
byId("prev").onclick=()=>{page--;renderRows();};
byId("next").onclick=()=>{page++;renderRows();};
byId("table-switch").onclick=switchTable;
byId("csv").onclick=exportRows;
document.addEventListener("keydown",event=>{
  if (event.key!=="Escape" || document.querySelector("dialog").open) return;
  if (active) stopTool();
  else if (!byId("tract-card").hidden) clearPoint();
});
if (typeof ResizeObserver !== "undefined") {
  const countyTextSize=new ResizeObserver(drawLocalCountyText);
  countyTextSize.observe(plot);
}
onlineView();

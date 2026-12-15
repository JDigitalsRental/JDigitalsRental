import {initializeApp} from "https://www.gstatic.com/firebasejs/12.19.0/firebase-app.js";
import {getAuth,onAuthStateChanged,signOut} from "https://www.gstatic.com/firebasejs/12.19.0/firebase-auth.js";
import {
  getFirestore,collection,doc,getDocs,getDocsFromServer,getCountFromServer,getDocFromServer,onSnapshot,query,orderBy,limit,where,startAfter,
  setDoc,getDoc,updateDoc,deleteDoc,writeBatch,runTransaction,serverTimestamp
} from "https://www.gstatic.com/firebasejs/12.19.0/firebase-firestore.js";
import {getStorage,ref as storageRef,uploadBytes,getBlob,deleteObject} from "https://www.gstatic.com/firebasejs/12.19.0/firebase-storage.js";

const firebaseConfig={
  apiKey:"AIzaSyDYxovJjUSbgiAPLbsNPpcUbrSCISnejqY",
  authDomain:"jdigitalrental.firebaseapp.com",
  projectId:"jdigitalrental",
  storageBucket:"jdigitalrental.firebasestorage.app",
  messagingSenderId:"611741872259",
  appId:"1:611741872259:web:01b3c2bec73d078999ebb6"
};

const app=initializeApp(firebaseConfig);
const auth=getAuth(app);
const db=getFirestore(app);
const evidenceStorage=getStorage(app);
// Shared, public-readable availability only. Firestore security rules must restrict writes to admin.
const jdrUnliRef=doc(db,"publicSettings","unliSwap");
let jdrUnliState={trophy:true,nonTrophy:true};
let jdrUnliReady=false;
function jdrPaintUnliAdmin(){
 for(const [key,id] of [["trophy","jdrTrophyToggle"],["nonTrophy","jdrNonTrophyToggle"]]){
  const button=document.getElementById(id);if(!button)continue;
  const enabled=jdrUnliState[key]!==false;
  button.textContent=enabled?"🟢 ON — Available":"🔴 OFF — FULL";
  button.style.background=enabled?"#104331":"#621d30";
  button.style.borderColor=enabled?"#26d987":"#e65c7b";
  button.disabled=!jdrUnliReady||auth.currentUser?.uid!==ADMIN_UID;
 }
}
function jdrStartUnliAdmin(){
 onSnapshot(jdrUnliRef,snap=>{
  const data=snap.exists()?snap.data():{};
  jdrUnliState={trophy:data.trophy!==false,nonTrophy:data.nonTrophy!==false};
  jdrUnliReady=true;jdrPaintUnliAdmin();
  document.getElementById("jdrUnliAdminStatus").textContent="Live availability is synced with the customer website.";
 },error=>{
  jdrUnliReady=false;jdrPaintUnliAdmin();
  document.getElementById("jdrUnliAdminStatus").textContent="Unable to read settings: "+error.message;
 });
 for(const [key,id] of [["trophy","jdrTrophyToggle"],["nonTrophy","jdrNonTrophyToggle"]]){
  document.getElementById(id).addEventListener("click",async()=>{
   if(!jdrUnliReady||auth.currentUser?.uid!==ADMIN_UID)return;
   const button=document.getElementById(id);button.disabled=true;
   try{
    // Update only the selected field; do not overwrite the other switch.
    await setDoc(jdrUnliRef,{[key]:jdrUnliState[key]===false,updatedAt:serverTimestamp()},{merge:true});
   }catch(error){jdrNotice("Could not update UNLI SWAP: "+error.message)}
   finally{jdrPaintUnliAdmin()}
  });
 }
}

// Replace this with the Apps Script Web App /exec URL after deployment.
const GOOGLE_DRIVE_UPLOAD_URL="https://script.google.com/macros/s/AKfycbxF83TFjp2hH1T7Vb3jBQ6Q0TR9S1xiEfSJv_AEtDB9wcZYGaAUoTW0prnJT2ngzKDp/exec";

const $=id=>document.getElementById(id);
let gameCache=new Map();
let selectedGameId=null;
let historyItems=[];
let historyVisible=15;

function gameName(g){return g?.name||g?.title||"Untitled Game"}

function activityData(type,gameId,g,details,slot=""){
  return {
    type,gameId,gameName:gameName(g),slot,details,
    actor:auth.currentUser?.email||auth.currentUser?.uid||"Admin",
    createdAt:serverTimestamp()
  };
}

async function commitActivity(kind,gameId,g,details,operation,slot=""){
  const batch=writeBatch(db);
  const gameRef=doc(db,"games",gameId);

  if(operation.action==="update")batch.update(gameRef,operation.data);
  else if(operation.action==="create")batch.set(gameRef,operation.data);
  else if(operation.action==="delete")batch.delete(gameRef);

  batch.set(
    doc(collection(db,"rentalActivity")),
    activityData(kind,gameId,g,details,slot)
  );

  await batch.commit();
}

function changeDetails(before,after){
  const changes=[];

  for(const slot of ["trophy","nonTrophy"]){
    const fields=slotFields(slot);
    const oldStatus=getSlotStatus(before,slot);
    const newStatus=getSlotStatus(after,slot);
    const label=slot==="trophy"?"Trophy":"Non-Trophy";

    if(oldStatus!==newStatus)
      changes.push(`${label}: ${oldStatus} → ${newStatus}`);

    const oldDate=dateToInput(before[fields.date]);
    const newDate=dateToInput(after[fields.date]);

    if(oldDate!==newDate||jdr109bExact(before[fields.date])!==jdr109bExact(after[fields.date]))
      changes.push(`${label} return: ${jdr109bLabel(before[fields.date])||"Not set"} → ${jdr109bLabel(after[fields.date])||"Not set"}`);
  }

  if(before.status!==after.status)
    changes.push(`Game: ${before.status||"Not set"} → ${after.status}`);

  if(dateToInput(before.availableDate)!==dateToInput(after.availableDate))
    changes.push("Release date changed");

  return changes;
}

function priceDetails(before,after){
  const a=getPrices(before);
  const b=getPrices(after);
  const changes=[];

  const fields=[
    ["weeklyTrophy","Trophy weekly"],
    ["weeklyNonTrophy","Non-Trophy weekly"],
    ["twoWeeksTrophy","Trophy 14 days"],
    ["twoWeeksNonTrophy","Non-Trophy 14 days"],
    ["monthlyTrophy","Trophy UNLI SWAP"],
    ["monthlyNonTrophy","Non-Trophy UNLI SWAP"],
    ["singleMonthlyTrophy","Trophy single-game monthly"],
    ["singleMonthlyNonTrophy","Non-Trophy single-game monthly"]
  ];

  for(const [key,label] of fields){
    if(a[key]!==b[key])
      changes.push(`${label}: ${money(a[key])} → ${money(b[key])}`);
  }

  return changes;
}

function renderHistory(){
  const filter=$("historyFilter").value;

  const selected=historyItems.filter(a=>
    filter==="all"||
    a.type===filter||
    (filter==="game"&&["game-added","game-deleted"].includes(a.type))
  );

  const box=$("historyList");
  box.replaceChildren();

  if(!selected.length){
    const p=document.createElement("p");
    p.className="history-empty";
    p.textContent="No recorded activities for this filter yet.";
    box.appendChild(p);
  }

  const icons={
    extension:"📅",
    return:"✅",
    status:"🔄",
    price:"💰",
    "game-added":"➕",
    "game-deleted":"🗑️"
  };

  const titles={
    extension:"Rental Extended",
    return:"Rental Returned",
    status:"Status Updated",
    price:"Prices Updated",
    "game-added":"Game Added",
    "game-deleted":"Game Deleted"
  };

  for(const a of selected.slice(0,historyVisible)){
    const item=document.createElement("div");
    item.className="history-item";

    const heading=document.createElement("strong");
    heading.textContent=
      `${icons[a.type]||"📝"} ${titles[a.type]||"Activity"} — ${a.gameName||"Unknown Game"}`;

    const detail=document.createElement("small");
    detail.textContent=(a.slot?a.slot+" • ":"")+(a.details||"");

    const meta=document.createElement("small");
    const dt=a.createdAt?.toDate?.();

    meta.textContent=
      (dt?dt.toLocaleString("en-PH",{timeZone:"Asia/Manila"}):"Time pending")+
      " • "+(a.actor||"Admin");

    item.append(heading,detail,meta);
    box.appendChild(item);
  }

  $("moreHistory").style.display=
    selected.length>historyVisible?"block":"none";
}

async function loadActivityHistory(startupReads=null){
  try{
    const snapshot=await jdrStartupRead(startupReads,"rentalActivity");

    historyItems=snapshot.docs.map(d=>({
      id:d.id,
      ...d.data()
    }));

    historyItems.sort((a,b)=>
      (b.createdAt?.seconds||0)-(a.createdAt?.seconds||0)
    );

    renderHistory();
  }catch(err){
    console.error("Activity history:",err);

    $("historyList").textContent=
      "History unavailable. Check Firestore rentalActivity read permissions.";
  }
}

$("historyFilter").addEventListener("change",()=>{
  historyVisible=15;
  renderHistory();
});

$("refreshHistory").addEventListener("click",loadActivityHistory);

$("clearHistory").addEventListener("click",async()=>{
  const button=$("clearHistory");
  if(!auth.currentUser||auth.currentUser.uid!==ADMIN_UID){
    jdrNotice("Admin access is required.");
    return;
  }
  const approved=await jdrConfirm(
    "PERMANENTLY DELETE ALL Rental Activity History?\n\n"+
    "This removes activity log records from Firebase and cannot be undone.\n"+
    "Games, rental slots, waiting list, and prices will NOT be deleted.\n\n"+
    "Press OK to delete, or Cancel to keep your history."
  );
  if(!approved)return;
  button.disabled=true;
  const original=button.textContent;
  button.textContent="Clearing history...";
  let deleted=0;
  try{
    // Delete only rentalActivity documents, in safe batches under Firestore limits.
    const snapshot=await getDocs(collection(db,"rentalActivity"));
    const docs=snapshot.docs;
    for(let i=0;i<docs.length;i+=400){
      const batch=writeBatch(db);
      for(const item of docs.slice(i,i+400))batch.delete(item.ref);
      await batch.commit();
      deleted+=Math.min(400,docs.length-i);
    }
    historyVisible=15;
    await loadActivityHistory();
    jdrNotice(deleted?`✅ Cleared ${deleted} activity records.`:"Activity History is already empty.");
  }catch(error){
    console.error("Clear history failed:",error);
    await loadActivityHistory();
    jdrNotice("Unable to clear all activity history. " +
      (error.code==="permission-denied"?"Firestore delete permission is not enabled. No rules were changed.":error.message||"Please retry.")+
      (deleted?`\n${deleted} records were already deleted before the error.`:""));
  }finally{
    button.disabled=false;
    button.textContent=original;
  }
});


$("moreHistory").addEventListener("click",()=>{
  historyVisible+=15;
  renderHistory();
});

const money=n=>"₱"+Number(n||0).toLocaleString("en-PH");

const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({
  "&":"&amp;",
  "<":"&lt;",
  ">":"&gt;",
  '"':"&quot;",
  "'":"&#39;"
}[c]));

function openModal(id){
  $(id).classList.add("active");
}

function closeModal(id){
  if(id==="manageModal"&&jdrRentalsMounted)jdrSwitchManageTab('game');
  $(id).classList.remove("active");
}

// V10.9B — public expiry, exact only when a recorded offset timestamp exists.
function jdr109bExact(value){
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value))return null;
  const ms=Date.parse(value);return Number.isFinite(ms)?ms:null;
}
function jdr109bDay(ms){const parts=Object.fromEntries(new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Manila',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date(ms)).map(p=>[p.type,p.value]));return `${parts.year}-${parts.month}-${parts.day}`;}
function jdr109bLabel(value){const ms=jdr109bExact(value);return ms===null?String(value||''):new Intl.DateTimeFormat('en-US',{timeZone:'Asia/Manila',year:'numeric',month:'short',day:'numeric',hour:'numeric',minute:'2-digit',hour12:true}).format(ms)+' PHT';}

function dateToInput(value){
  const exact=jdr109bExact(value);if(exact!==null)return jdr109bDay(exact);
  if(!value||/available now/i.test(String(value)))
    return "";

  if(/^\d{4}-\d{2}-\d{2}$/.test(value))
    return value;

  const text=String(value).trim();
  const match=text.match(/^(\w+)\s+(\d{1,2}),?\s+(\d{4})$/);
  const d=match?new Date(`${match[1]} ${match[2]}, ${match[3]} 12:00:00`):new Date(text);

  if(Number.isNaN(d.getTime()))
    return "";

  return [
    d.getFullYear(),
    String(d.getMonth()+1).padStart(2,"0"),
    String(d.getDate()).padStart(2,"0")
  ].join("-");
}

function dateToText(value){
  if(!value)return "";

  const [y,m,d]=value.split("-").map(Number);

  return new Date(y,m-1,d).toLocaleDateString("en-US",{
    month:"long",
    day:"numeric",
    year:"numeric"
  });
}

function todayISO(){
  return jdr94Today();
}

function isDue(date){
  const iso=dateToInput(date);
  const exact=jdr109bExact(date);return exact!==null?exact<=Date.now():!!iso&&iso<=todayISO();
}

function addWeek(iso){
  const [y,m,d]=iso.split("-").map(Number);
  const date=new Date(y,m-1,d);

  date.setDate(date.getDate()+7);

  return [
    date.getFullYear(),
    String(date.getMonth()+1).padStart(2,"0"),
    String(date.getDate()).padStart(2,"0")
  ].join("-");
}
function addMonth(iso){
  const [y,m,d]=iso.split("-").map(Number);
  const target=new Date(y,m,1);

  const lastDay=new Date(
    target.getFullYear(),
    target.getMonth()+1,
    0
  ).getDate();

  target.setDate(Math.min(d,lastDay));

  return [
    target.getFullYear(),
    String(target.getMonth()+1).padStart(2,"0"),
    String(target.getDate()).padStart(2,"0")
  ].join("-");
}

function numberFrom(id){
  const raw=$(id).value.trim();

  if(raw==="")
    throw Error("Please complete all six price fields.");

  const n=Number(raw);

  if(!Number.isFinite(n)||n<0)
    throw Error("Please enter valid prices.");

  return n;
}

function pricesFromForm(prefix){
  const weeklyTrophy=numberFrom(prefix+"WeeklyTrophy");
  const weeklyNonTrophy=numberFrom(prefix+"WeeklyNonTrophy");
  const twoWeeksTrophy=numberFrom(prefix+"TwoWeeksTrophy");
  const twoWeeksNonTrophy=numberFrom(prefix+"TwoWeeksNonTrophy");
  const monthlyTrophy=numberFrom(prefix+"MonthlyTrophy");
  const monthlyNonTrophy=monthlyTrophy; // One shared UNLI SWAP price for both slots
  const singleMonthlyTrophy=numberFrom(prefix+"SingleMonthlyTrophy");
  const singleMonthlyNonTrophy=numberFrom(prefix+"SingleMonthlyNonTrophy");

  return {
    weeklyTrophy,
    weeklyNonTrophy,
    twoWeeksTrophy,
    twoWeeksNonTrophy,
    monthlyTrophy,
    monthlyNonTrophy,
    singleMonthlyTrophy,
    singleMonthlyNonTrophy,
    weekly:weeklyTrophy,
    monthly:monthlyTrophy
  };
}

function getPrices(g){
  return {
    weeklyTrophy:Number(g.weeklyTrophy??g.weekly??350),
    weeklyNonTrophy:Number(g.weeklyNonTrophy??300),
    twoWeeksTrophy:Number(g.twoWeeksTrophy??650),
    twoWeeksNonTrophy:Number(g.twoWeeksNonTrophy??550),
    monthlyTrophy:Number(g.monthlyTrophy??850),
    monthlyNonTrophy:Number(g.monthlyTrophy??850),
    singleMonthlyTrophy:Number(g.singleMonthlyTrophy??500),
    singleMonthlyNonTrophy:Number(g.singleMonthlyNonTrophy??400)
  };
}

const rentplayPriceKeys=["weeklyTrophy","weeklyNonTrophy","twoWeeksTrophy","twoWeeksNonTrophy","singleMonthlyTrophy","singleMonthlyNonTrophy","monthlyTrophy","monthlyNonTrophy"];
function rentplayPricesFromForm(prefix,existing){
  const base=existing?.rentplayPrices||{};
  const original=prefix==="new"?pricesFromForm("new"):getPrices(existing||{});
  const result={};
  for(const key of rentplayPriceKeys){
    const field=$(prefix+"Rentplay"+key.charAt(0).toUpperCase()+key.slice(1));
    if(!field)throw Error("RENTPLAY PH price fields missing. Refresh admin.html.");
    const raw=field.value.trim();
    if(raw===""){
      result[key]=Number(base[key]??original[key]);
    }else{
      const value=Number(raw);
      if(!Number.isFinite(value)||value<0)throw Error("Invalid RENTPLAY PH price: "+key);
      result[key]=value;
    }
  }
  return result;
}
function fillRentplayPrices(prefix,game){
  for(const key of rentplayPriceKeys){
    const field=$(prefix+"Rentplay"+key.charAt(0).toUpperCase()+key.slice(1));
    if(field)field.value=game?.rentplayPrices?.[key]??"";
  }
}

function slotFields(slot){
  return slot==="trophy"
    ?{status:"trophyStatus",date:"trophyDate"}
    :{status:"nonTrophyStatus",date:"nonTrophyDate"};
}

function normalizedSlotStatus(value){
  if(value===true)return "currently-rented";
  if(value===false)return "available";

  const text=String(value??"").toLowerCase().trim();

  if([
    "currently-rented",
    "currently rented",
    "rented",
    "true"
  ].includes(text))
    return "currently-rented";

  if([
    "available",
    "available now",
    "false",
    "open"
  ].includes(text))
    return "available";

  return "";
}

function getSlotStatus(game,slot){
  const fields=slotFields(slot);
  const explicit=normalizedSlotStatus(game[fields.status]);

  if(explicit)return explicit;

  const date=String(game[fields.date]||"").trim();

  if(/^available now$/i.test(date))
    return "available";

  if(game.status==="currently-rented")
    return "currently-rented";

  return "available";
}

function slotState(game,slot){
  if(game[jdr10OutKey(slot)]===true)return "sold";
  if(game.status==="upcoming")
    return "upcoming";

  if(getSlotStatus(game,slot)==="available")
    return "available";

  const date=game[slotFields(slot).date];

  return isDue(date)?"due":"rented";
}

function slotText(state){
  if(state==="sold")return "👑 PERMANENTLY SOLD";
  if(state==="due")return "🟡 DUE FOR RETURN";
  if(state==="rented")return "🔴 CURRENTLY RENTED";
  if(state==="upcoming")return "🟡 UPCOMING";
  return "🟢 AVAILABLE";
}

function overallStatus(game){
  if(game.status==="upcoming")
    return "upcoming";

  const a=slotState(game,"trophy");
  const b=slotState(game,"nonTrophy");

  if(a==="available"||b==="available")
    return "available";

  if(a==="sold"&&b==="sold")return "sold";
  if(a==="due"||b==="due")
    return "due";

  return "rented";
}

function derivedGameStatus(trophy,nonTrophy,currentStatus){
  if(currentStatus==="upcoming")return "upcoming";

  // Overall is available whenever at least one slot is available.
  return trophy==="currently-rented" &&
    nonTrophy==="currently-rented"
      ?"currently-rented"
      :"available";
}

function slotHTML(game,slot){
  const state=slotState(game,slot);
  const date=game[slotFields(slot).date];
  const label=slot==="trophy"?"🏆 Trophy":"🎮 Non-Trophy";

  return `
    <div class="slot-row">
      <span>${label}</span>
      <span class="slot-badge ${state}">
        ${slotText(state)}
      </span>
    </div>
    <div>
      ${
        state==="available"
          ?"Available Now"
            :state==="sold"
              ?"No rental expiry"
          :state==="upcoming"
            ?"Not released yet"
            :"Expected return: "+esc(jdr109bLabel(date)||"Date not set")
      }
    </div>
  `;
}

async function loadAdminGames(startupReads=null){
  const snapshot=await jdrStartupRead(startupReads,"games");

  gameCache.clear();
  $("gameGrid").innerHTML="";

  let active=0;
  let availableSlots=0;
  let dueToday=0;
  let overdue=0;

  const alerts=[];
  const today=todayISO();

  snapshot.forEach(gameDoc=>{
    const g=gameDoc.data();
    gameCache.set(gameDoc.id,g);

    if(g.status!=="upcoming"){
      for(const slot of ["trophy","nonTrophy"]){
        const state=slotState(g,slot);
        const label=slot==="trophy"?"🏆 Trophy":"🎮 Non-Trophy";
        const name=g.name||g.title||"Untitled Game";

        if(state==="sold")continue;
        if(state==="available"){
          availableSlots++;
        }else{
          active++;

          const raw=g[slotFields(slot).date];
          const iso=dateToInput(raw);

          if(jdr109bExact(raw)!==null&&jdr109bExact(raw)<=Date.now()){
            overdue++;
            alerts.push({id:gameDoc.id,name,label,iso,raw,kind:"Overdue",rank:0});
          }else if(iso===today){
            dueToday++;
            alerts.push({
              id:gameDoc.id,name,label,iso,raw,
              kind:"Due Today",rank:1
            });
          }else if(iso&&iso<today){
            overdue++;
            alerts.push({
              id:gameDoc.id,name,label,iso,raw,
              kind:"Overdue",rank:0
            });
          }
        }
      }
    }

    const p=getPrices(g);
    const status=overallStatus(g);
    const card=document.createElement("article");

    card.className="game-card";

    card.innerHTML=`
      <div class="game-top">
        <h3>${esc(g.name||g.title||"Untitled Game")}</h3>
        <span class="status ${status}">
          ${slotText(status)}
        </span>
      </div>

      <div class="price-grid">
        <div class="price-box">
          <small>🏆 Weekly Trophy</small>
          <strong>${money(p.weeklyTrophy)}</strong>
        </div>

        <div class="price-box">
          <small>🎮 Weekly Non-Trophy</small>
          <strong>${money(p.weeklyNonTrophy)}</strong>
        </div>

        <div class="price-box"><small>🏆 14 Days Trophy</small><strong>${money(p.twoWeeksTrophy)}</strong></div>
        <div class="price-box"><small>🎮 14 Days Non-Trophy</small><strong>${money(p.twoWeeksNonTrophy)}</strong></div>

        <div class="price-box">
          <small>🏆 Monthly UNLI Trophy</small>
          <strong>${money(p.monthlyTrophy)}</strong>
        </div>

        <div class="price-box">
          <small>🎮 Monthly UNLI Non-Trophy</small>
          <strong>${money(p.monthlyNonTrophy)}</strong>
        </div>

        <div class="price-box">
          <small>🏆 1 Month Single Game — Trophy</small>
          <strong>${money(p.singleMonthlyTrophy)}</strong>
        </div>

        <div class="price-box">
          <small>🎮 1 Month Single Game — Non-Trophy</small>
          <strong>${money(p.singleMonthlyNonTrophy)}</strong>
        </div>
      </div>

      <div class="details">
        ${slotHTML(g,"trophy")}
        ${slotHTML(g,"nonTrophy")}

        ${
          g.status==="upcoming"
            ?"<p>📅 Release: "+esc(g.availableDate||"Date TBA")+"</p>"
            :""
        }
      </div>

      <button class="manage" type="button">
        Manage Game
      </button>
    `;

    card.querySelector(".manage").addEventListener("click",()=>{
      openManage(gameDoc.id);
    });

    $("gameGrid").appendChild(card);
  });

  $("totalGames").textContent=snapshot.size;
  $("activeSlots").textContent=active;
  $("availableSlots").textContent=availableSlots;
  $("dueToday").textContent=dueToday;
  $("overdueSlots").textContent=overdue;

  const alertBox=$("priorityAlerts");
  alertBox.replaceChildren();

  alerts.sort((a,b)=>
    a.rank-b.rank||a.iso.localeCompare(b.iso)
  );

  if(!alerts.length){
    const empty=document.createElement("p");
    empty.className="priority-empty";
    empty.textContent=
      "✅ No due or overdue rental slots right now.";

    alertBox.appendChild(empty);
  }

  for(const item of alerts){
    const row=document.createElement("div");
    row.className="priority-item";

    const info=document.createElement("div");
    const title=document.createElement("strong");

    title.textContent=
      (item.rank===0?"🔴 ":"🟡 ")+
      item.kind+" — "+item.name;

    const detail=document.createElement("small");

    detail.textContent=
      item.label+
      " • Expected return: "+
      (jdr109bLabel(item.raw)||dateToText(item.iso))+
      " • Awaiting confirmed return";

    info.append(title,detail);

    const button=document.createElement("button");
    button.type="button";
    button.textContent="Manage";

    button.addEventListener("click",()=>{
      openManage(item.id);
    });

    row.append(info,button);
    alertBox.appendChild(row);
  }

  jdrGameFirstChoices();
  jdrFinderRender();
  // Waiting-list total is updated by the bounded notification listener.
}
function updateManageSlotUI(slot){
  const prefix=slot==="trophy"?"manageTrophy":"manageNonTrophy";
  const status=$(prefix+"Status").value;
  const date=$(prefix+"Date").value;

  const state=
    status==="available"?"available":
    isDue(dateToInput(gameCache.get(selectedGameId)?.[slotFields(slot).date])===date?gameCache.get(selectedGameId)?.[slotFields(slot).date]:date)?"due":"rented";

  const badge=$(prefix+"Badge");

  badge.className="slot-badge "+state;
  badge.textContent=slotText(state);

  const notice=$(prefix+"Notice");

  const confirmButton=$(
    slot==="trophy"
      ?"confirmTrophyReturn"
      :"confirmNonTrophyReturn"
  );

  if($("manageStatusUpcoming").checked){
    notice.textContent="This game is still upcoming.";
    confirmButton.disabled=true;
  }else if(status==="available"){
    notice.textContent="This slot is available.";
    confirmButton.disabled=true;
  }else{
    notice.textContent=state==="due"
      ?"Return date reached. Check the renter's disable video before confirming."
      :"Currently rented. Confirm return only after checking proof.";

    confirmButton.disabled=false;
  }

  updateExtensionPreview(slot);
  if(jdr10HasSales(gameCache.get(selectedGameId))){confirmButton.disabled=true;extensionElements(slot).button.disabled=true;notice.textContent='Permanent sales exist. Use Renters & PSN for rental changes.';}
}

// Move the existing Rental Management form into the selected game's window.
// One live form is reused: no duplicate IDs, writes, or Firebase collections.
let jdrRentalsMounted=false;
let jdrRentalScopeGameId=null;
function jdrRestoreRentalPanel(){
 if(!jdrRentalsMounted)return;
 const section=$('rentalManagementModal').querySelector('.psn-panel');
 if(section){const host=$('rentalManagementModal').querySelector('.management-modal-card')||$('rentalManagementModal').querySelector('.manage-modal-card');host.appendChild(section);}
 jdrRentalsMounted=false;
 jdrRentalScopeGameId=null;
 jdrGameFirstChoices();
 $('rentalSearch').value='';
 psnRender();
}
function jdrRenderAccountSlots(){
 const host=$('jdrAccountSlots');if(!host)return;
 host.replaceChildren();
 if(!jdrRentalsMounted||!jdrRentalScopeGameId)return;
 const gameId=jdrRentalScopeGameId;
 const owners=psnAccounts.filter(a=>(a.gameIds||[]).includes(gameId))
  .sort((a,b)=>(a.email||'').localeCompare(b.email||''));
 const total=owners.length*2;
 const used=(slot)=>owners.filter(a=>!jdr10Sold(a,slot)&&!jdr10Free(a,slot,psnRentals)).length;
 const sold=(slot)=>owners.filter(a=>jdr10Sold(a,slot)).length;const soldTotal=sold('trophy')+sold('nonTrophy');
 const trophyUsed=used('trophy'),nonTrophyUsed=used('nonTrophy'),rented=trophyUsed+nonTrophyUsed;
 const summary=document.createElement('section');summary.className='jdr-slot-summary';
 psnLine(summary,'strong','📊 Live PSN Slot Availability');
 const grid=document.createElement('div');grid.className='jdr-slot-counts';
 for(const [label,num,kind] of [['TOTAL',total,'total'],['RENTED',rented,'rented'],['SOLD',soldTotal,'rented'],['AVAILABLE',total-rented-soldTotal,'available']]){
  const tile=document.createElement('div');tile.className='jdr-slot-count '+kind;
  psnLine(tile,'strong',String(num));psnLine(tile,'small',label);grid.append(tile);
 }
 summary.append(grid);
 psnLine(summary,'div','🏆 Trophy: '+(owners.length-trophyUsed-sold('trophy'))+' available / '+trophyUsed+' occupied / '+sold('trophy')+' sold');
 psnLine(summary,'div','🎮 Non-Trophy: '+(owners.length-nonTrophyUsed-sold('nonTrophy'))+' available / '+nonTrophyUsed+' occupied / '+sold('nonTrophy')+' sold');
 psnLine(summary,'small','Based on saved PSN renter records. Customer website availability is separate; check account sharing before assigning.');
 host.append(summary);
 if(!owners.length){psnLine(host,'p','No PSN accounts own this game yet. Add the game to a PSN account first.');return;}
 for(const [index,account] of owners.entries()){
  const card=document.createElement('section');card.className='jdr-account-card';
  psnLine(card,'h4',`📧 Account ${index+1}: ${account.email||'No email'}`);
  if(account.region)psnLine(card,'small','🌎 '+account.region);
  for(const slot of ['trophy','nonTrophy']){
   const panel=document.createElement('div');panel.className='jdr-account-slot';
   psnLine(panel,'strong',psnSlotLabel(slot));
   const active=psnRentals.filter(r=>r.accountId===account.id&&r.gameId===gameId&&r.slot===slot&&r.status==='rented')
     .sort((a,b)=>(b.updatedAt?.seconds||0)-(a.updatedAt?.seconds||0));
   if(jdr10Sold(account,slot)){psnLine(panel,'small','👑 PERMANENTLY SOLD — not for rental');if(active.length)psnLine(panel,'small','⚠️ Conflict: active rental record exists. Review immediately.');}
   else if(active.length){
    const r=active[0];
    psnLine(panel,'small','🔴 CURRENTLY RENTED • '+(r.renterName||'Unnamed renter'));
    psnLine(panel,'small','Start: '+jdr93Label(r.startDate,r.startAt)+' • Expected return: '+jdr93Label(r.returnDate,r.returnAt));
    if(active.length>1)psnLine(panel,'small','⚠️ Multiple active records: '+active.length+'. Review duplicate assignments.');
    const btn=document.createElement('button');btn.type='button';btn.textContent='✏️ Edit Renter';
    btn.onclick=()=>{jdrPrefillAccountSlot(account.id,slot,r);};
    panel.append(btn);
   }else{
    psnLine(panel,'small','🟢 No active renter for this game/slot');
    const btn=document.createElement('button');btn.type='button';btn.textContent='➕ Assign Renter';
    btn.disabled=!jdr10Free(account,slot,psnRentals);btn.onclick=()=>{if(jdr10Free(account,slot,psnRentals))jdrPrefillAccountSlot(account.id,slot,null);};
    panel.append(btn);
   }
   card.append(panel);
  }
  host.append(card);
 }
}
function jdrPrefillAccountSlot(accountId,slot,rental){
 if(jdr10Sold(psnAccounts.find(a=>a.id===accountId),slot)){jdrNotice('This slot is permanently sold.');return;}
 const form=$('psnRentalForm');if(!form)return;
 $('psnRentalEditId').value=rental?.id||'';
 jdrGameFirstPrefill(jdrRentalScopeGameId||'',accountId);
 $('psnRentalSlot').value=slot;
 $('psnRenterName').value=rental?.renterName||'';$('jdr92RentalPhone').value=rental?.phoneNumber||'';
 $('psnStartDate').value=rental?.startDate||'';
 $('psnReturnDate').value=rental?.returnDate||'';jdr93Prefill(rental);
 $('psnRentalStatus').value=rental?.status||'rented';
 $('psnRentalSave').textContent=rental?'💾 Update Assignment':'💾 Save Assignment';
 form.scrollIntoView({behavior:'smooth',block:'start'});
}
function jdrGameRentalFilter(){
 if(!jdrRentalsMounted||!selectedGameId)return;
 const gameId=selectedGameId;
 jdrRentalScopeGameId=gameId;
 const owners=psnAccounts.filter(a=>(a.gameIds||[]).includes(gameId));
 jdrGameFirstChoices(gameId,$('psnRentalAccount').value);
 const title=psnGameTitle(gameId);
 $('jdrGameRentalSummary').textContent='🎮 '+title+' • '+owners.length+' PSN account(s) own this game. Choose an account to assign a renter. Only rentals for this game are shown below.';
 $('rentalSearch').value='';
 psnRender();
 jdrRenderAccountSlots();
}
function jdrSwitchManageTab(tab){
 const rental=tab==='renters';
 $('jdrGameDetails').style.display=rental?'none':'';
 $('jdrUnifiedRentals').style.display=rental?'block':'none';
 $('jdrGameTab').setAttribute('aria-selected',String(!rental));
 $('jdrRentersTab').setAttribute('aria-selected',String(rental));
 if(rental){
  const section=$('rentalManagementModal').querySelector('.psn-panel');
  if(section){$('jdrRentalMount').appendChild(section);jdrRentalsMounted=true;}
  jdrRentalScopeGameId=selectedGameId;
  psnRender();
  psnLoad().then(jdrGameRentalFilter);
 }else{
  $('psnRentalGame').disabled=false;
  jdrRestoreRentalPanel();
 }
 $('manageModal').querySelector('.manage-modal-card').scrollTop=0;
}
$('jdrGameTab').onclick=()=>jdrSwitchManageTab('game');
$('jdrRentersTab').onclick=()=>jdrSwitchManageTab('renters');
function openManage(id){
  const g=gameCache.get(id);
  if(!g)return;

  if(jdrRentalsMounted)jdrSwitchManageTab('game');
  selectedGameId=id;
  coverData.manage=null;
  $("manageGameCover").value="";
  $("manageGameCoverHint").textContent="Leave empty to keep the current image.";
  showCover("manage",g.image||"");

  const p=getPrices(g);
  // RENTPLAY PH uses the same game prices; no separate pricing form.

  fillMediaForm("manage",g);

  $("manageGameName").textContent=
    g.name||g.title||"Manage Game";

  $("manageStatusUpcoming").checked=g.status==="upcoming";
  $("manageStatus").value=
    g.status==="upcoming"?"upcoming":"available";

  for(const key of [
    "WeeklyTrophy",
    "WeeklyNonTrophy",
    "TwoWeeksTrophy",
    "TwoWeeksNonTrophy",
    "MonthlyTrophy",
    "MonthlyNonTrophy",
    "SingleMonthlyTrophy",
    "SingleMonthlyNonTrophy"
  ]){
    const field=key.charAt(0).toLowerCase()+key.slice(1);
    $("manage"+key).value=p[field];
  }

  $("manageAvailableDate").value=
    dateToInput(g.availableDate);

  $("manageTrophyStatus").value=
    getSlotStatus(g,"trophy");

  $("manageNonTrophyStatus").value=
    getSlotStatus(g,"nonTrophy");

  $("manageTrophyDate").value=
    dateToInput(g.trophyDate);

  $("manageNonTrophyDate").value=
    dateToInput(g.nonTrophyDate);

  $("trophyExtensionPeriod").value="week";
  $("nonTrophyExtensionPeriod").value="week";

  updateManageSlotUI("trophy");
  updateManageSlotUI("nonTrophy");
  const locked=jdr10HasSales(g);
  for(const k of ['manageTrophyStatus','manageNonTrophyStatus','manageTrophyDate','manageNonTrophyDate','manageStatusUpcoming','manageAvailableDate'])$(k).disabled=locked;
  $('deleteGame').disabled=locked;
  if(locked){for(const slot of ['Trophy','NonTrophy']){$('confirm'+slot+'Return').disabled=true;$('extend'+slot).disabled=true;$('manage'+slot+'Notice').textContent='Permanent sales exist. Use Renters & PSN to manage rentals.';}}
  openModal("manageModal");
}

function readSlot(prefix){
  const status=$(prefix+"Status").value;
  const date=$(prefix+"Date").value;

  if(status==="currently-rented"&&!date){
    throw Error(
      "Please enter an expected return date for every rented slot."
    );
  }

  return {
    status,
    date:status==="available"?"Available Now":dateToText(date)
  };
}

function formGameData(prefix){
  const prices=pricesFromForm(prefix);

  const protectedGame=prefix==="manage"&&jdr10HasSales(gameCache.get(selectedGameId))?gameCache.get(selectedGameId):null;
  const trophy=protectedGame?{status:protectedGame.trophyStatus,date:protectedGame.trophyDate}:readSlot(prefix==="new"?"newTrophy":"manageTrophy");

  const nonTrophy=protectedGame?{status:protectedGame.nonTrophyStatus,date:protectedGame.nonTrophyDate}:readSlot(prefix==="new"?"newNonTrophy":"manageNonTrophy");

  const selectedStatus=$(
    prefix==="new"
      ?"newGameStatusUpcoming"
      :"manageStatusUpcoming"
  ).checked?"upcoming":"available";

  const availableDate=dateToText(
    $(prefix==="new"
      ?"newGameAvailableDate"
      :"manageAvailableDate").value
  );

  if(selectedStatus==="upcoming"&&!availableDate){
    throw Error("Please select the upcoming release date.");
  }

  return {
    ...prices,
    status:derivedGameStatus(
      trophy.status,
      nonTrophy.status,
      selectedStatus
    ),
    availableDate:selectedStatus==="upcoming"?availableDate:"",
    trophyStatus:trophy.status,
    nonTrophyStatus:nonTrophy.status,
    trophyDate:trophy.date,
    nonTrophyDate:nonTrophy.date
  };
}


function safeHttpsUrl(value,kind){
  const raw=String(value||"").trim();
  if(!raw)return "";
  let url;
  try{url=new URL(raw)}catch{throw Error("Please enter a valid "+kind+" URL.");}
  if(url.protocol!=="https:")throw Error(kind+" URL must use HTTPS.");
  return url.href;
}
function youtubeTrailerUrl(value){
  const href=safeHttpsUrl(value,"YouTube trailer");
  if(!href)return "";
  const url=new URL(href);
  const host=url.hostname.toLowerCase();
  const validHosts=["youtube.com","www.youtube.com","m.youtube.com","youtu.be","www.youtu.be","youtube-nocookie.com","www.youtube-nocookie.com"];
  if(!validHosts.includes(host))throw Error("Trailer must be a YouTube link.");
  let videoId="";
  if(host.endsWith("youtu.be"))videoId=url.pathname.split("/")[1]||"";
  else if(url.pathname==="/watch")videoId=url.searchParams.get("v")||"";
  else if(url.pathname.startsWith("/embed/")||url.pathname.startsWith("/shorts/")||url.pathname.startsWith("/live/"))
    videoId=url.pathname.split("/")[2]||"";
  if(!/^[a-zA-Z0-9_-]{11}$/.test(videoId))throw Error("Invalid YouTube video ID. Please paste an official trailer link.");
  return "https://www.youtube.com/watch?v="+videoId;
}
function mediaFromForm(prefix){
  const screenshots=$(prefix+"Screenshots").value.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
  if(screenshots.length>8)throw Error("Maximum 8 screenshots per game.");
  return {
    description:$(prefix+"Description").value.trim().slice(0,5000),
    trailerUrl:youtubeTrailerUrl($(prefix+"TrailerUrl").value),
    screenshots:screenshots.map(url=>safeHttpsUrl(url,"Screenshot")),
    developer:$(prefix+"Developer").value.trim().slice(0,150),
    publisher:$(prefix+"Publisher").value.trim().slice(0,150),
    releaseDate:$(prefix+"ReleaseDate").value
  };
}
function fillMediaForm(prefix,g){
  $(prefix+"Description").value=g.description||"";
  $(prefix+"TrailerUrl").value=g.trailerUrl||"";
  $(prefix+"Screenshots").value=Array.isArray(g.screenshots)?g.screenshots.join("\n"):"";
  $(prefix+"Developer").value=g.developer||"";
  $(prefix+"Publisher").value=g.publisher||"";
  $(prefix+"ReleaseDate").value=dateToInput(g.releaseDate);
}


/* IMAGE UPLOAD: compressed cover stored in the game's existing image field.
   No Firebase Storage or billing setup needed. Keep images small: Firestore has
   a 1 MiB document limit. */
const coverData={new:null,manage:null};
async function compressCover(file){
  if(!file || !file.type.startsWith("image/"))throw Error("Please select an image file.");
  if(file.size>12*1024*1024)throw Error("Image is too large. Please choose one under 12 MB.");
  const bitmap=await createImageBitmap(file);
  try{
    for(const width of [600,480,360,280]){
      const scale=Math.min(1,width/bitmap.width,800/bitmap.height);
      const canvas=document.createElement("canvas");
      canvas.width=Math.max(1,Math.round(bitmap.width*scale));
      canvas.height=Math.max(1,Math.round(bitmap.height*scale));
      canvas.getContext("2d").drawImage(bitmap,0,0,canvas.width,canvas.height);
      for(const quality of [.78,.65,.5,.35]){
        const result=canvas.toDataURL("image/jpeg",quality);
        if(result.length<160000)return result;
      }
    }
    throw Error("Unable to compress this photo. Try a smaller image.");
  }finally{bitmap.close();}
}
function showCover(prefix,src){
  const img=$(prefix+"GameCoverPreview");
  if(src){img.src=src;img.style.display="block";}
  else{img.removeAttribute("src");img.style.display="none";}
}
for(const prefix of ["new","manage"]){
  $(prefix+"GameCover").addEventListener("change",async e=>{
    const file=e.target.files?.[0];
    coverData[prefix]=null;
    if(!file){showCover(prefix,prefix==="manage"?gameCache.get(selectedGameId)?.image:"");return;}
    $(prefix+"GameCoverHint").textContent="⏳ Preparing photo...";
    try{
      coverData[prefix]=await compressCover(file);
      showCover(prefix,coverData[prefix]);
      $(prefix+"GameCoverHint").textContent="✅ Ready! Click Save to apply the cover.";
    }catch(err){
      e.target.value="";
      $(prefix+"GameCoverHint").textContent="❌ "+err.message;
      jdrNotice(err.message);
    }
  });
}

/* SAVE GAME CHANGES */

$("saveGameChanges").addEventListener("click",async()=>{
  if(!selectedGameId)return;

  const btn=$("saveGameChanges");

  try{
    if($("manageGameCover").files.length && !coverData.manage)
      throw Error("Please wait for the cover to finish processing.");
    const updates={...formGameData("manage"),...mediaFromForm("manage")};
    if(coverData.manage)updates.image=coverData.manage;

    btn.disabled=true;

    const previous=gameCache.get(selectedGameId);
    for(const slot of ['trophy','nonTrophy']){
      const f=slotFields(slot),old=previous[f.date];
      if(jdr109bExact(old)!==null&&!jdr10HasSales(previous)){
        if(updates[f.status]!==previous[f.status]||dateToInput(updates[f.date])!==dateToInput(old))throw Error('Use Renters & PSN to change the status or expiry of a timed rental.');
        updates[f.date]=old;
      }
    }
    if(jdr10HasSales(previous))for(const k of ['status','availableDate','trophyStatus','trophyDate','nonTrophyStatus','nonTrophyDate'])delete updates[k];
    const next={...previous,...updates};

    const statusChanges=changeDetails(previous,next);
    const priceChanges=priceDetails(previous,next);

    const batch=writeBatch(db);

    batch.update(
      doc(db,"games",selectedGameId),
      updates
    );

    if(statusChanges.length){
      batch.set(
        doc(collection(db,"rentalActivity")),
        activityData(
          "status",
          selectedGameId,
          previous,
          statusChanges.join(" | ")
        )
      );
    }

    if(priceChanges.length){
      batch.set(
        doc(collection(db,"rentalActivity")),
        activityData(
          "price",
          selectedGameId,
          previous,
          priceChanges.join(" | ")
        )
      );
    }

    await batch.commit();

    closeModal("manageModal");

    await loadAdminGames();
    await psnSyncFromGames();
    await loadActivityHistory();

    jdrNotice("Game and slot statuses updated successfully! 🎮");

  }catch(error){
    console.error(error);
    jdrNotice(error.message||"Unable to save changes.");
  }finally{
    btn.disabled=false;
  }
});

/* CONFIRM RENTAL RETURN */

async function confirmReturn(slot){
  if(!selectedGameId)return;

  const g=gameCache.get(selectedGameId);

  if(!g||g.status==="upcoming")return;
  if(jdr10HasSales(g)){jdrNotice("Use Renters & PSN to confirm actual rental returns. Permanent slots cannot be reopened.");return;}

  const label=slot==="trophy"?"Trophy":"Non-Trophy";
  const fields=slotFields(slot);

  if(jdr109bExact(g[fields.date])!==null){jdrNotice("Use Renters & PSN to confirm the actual timed rental return.");return;}

  if(getSlotStatus(g,slot)==="available"){
    jdrNotice(label+" slot is already available.");
    return;
  }

  if(!await jdrConfirm(
    "Have you checked the renter's disable video?\n\n"+
    "Confirm return of "+label+" slot for "+
    (g.name||g.title)+"?"
  ))return;

  const btn=$(
    slot==="trophy"
      ?"confirmTrophyReturn"
      :"confirmNonTrophyReturn"
  );

  btn.disabled=true;

  try{
    const otherSlot=
      slot==="trophy"?"nonTrophy":"trophy";

    const otherStatus=getSlotStatus(g,otherSlot);

    const updates={
      [fields.status]:"available",
      [fields.date]:"Available Now",
      status:derivedGameStatus(
        slot==="trophy"?"available":otherStatus,
        slot==="nonTrophy"?"available":otherStatus,
        g.status
      )
    };

    await commitActivity(
      "return",
      selectedGameId,
      g,
      `Previous return: ${g[fields.date]||"Not set"} → Available Now`,
      {action:"update",data:updates},
      label
    );

    closeModal("manageModal");

    await loadAdminGames();
    await psnSyncFromGames();
    await loadActivityHistory();

    jdrNotice(
      "✅ "+label+
      " return confirmed! Slot is now available."
    );

  }catch(error){
    console.error(error);
    jdrNotice("Unable to confirm return.");
  }finally{
    btn.disabled=false;
  }
}

$("confirmTrophyReturn").addEventListener(
  "click",
  ()=>confirmReturn("trophy")
);

$("confirmNonTrophyReturn").addEventListener(
  "click",
  ()=>confirmReturn("nonTrophy")
);

/* RENTAL EXTENSION */

function extensionElements(slot){
  const trophy=slot==="trophy";

  return {
    date:$(
      trophy?"manageTrophyDate":"manageNonTrophyDate"
    ),
    status:$(
      trophy?"manageTrophyStatus":"manageNonTrophyStatus"
    ),
    period:$(
      trophy?"trophyExtensionPeriod":"nonTrophyExtensionPeriod"
    ),
    preview:$(
      trophy?"trophyExtensionPreview":"nonTrophyExtensionPreview"
    ),
    button:$(
      trophy?"extendTrophy":"extendNonTrophy"
    )
  };
}
function getExtendedDate(iso,period){
  if(!iso)return "";

  return period==="month"
    ?addMonth(iso)
    :addWeek(iso);
}

function updateExtensionPreview(slot){
  const el=extensionElements(slot);
  const game=gameCache.get(selectedGameId);
  const fields=slotFields(slot);

  const savedDate=game
    ?dateToInput(game[fields.date])
    :"";

  const shownDate=el.date.value;

  if($("manageStatusUpcoming").checked){
    el.preview.textContent=
      "Upcoming games cannot be extended.";

    el.button.disabled=true;
    return;
  }

  if(el.status.value!=="currently-rented"){
    el.preview.textContent=
      "This slot is available. Extension is not needed.";

    el.button.disabled=true;
    return;
  }

  if(!shownDate){
    el.preview.textContent=
      "Please enter an expected return date.";

    el.button.disabled=true;
    return;
  }

  if(!savedDate||savedDate!==shownDate){
    el.preview.textContent=
      "The return date has unsaved changes. Save Changes first, then reopen this game.";

    el.button.disabled=true;
    return;
  }

  const next=getExtendedDate(
    savedDate,
    el.period.value
  );

  el.preview.innerHTML=`
    <div>
      Current Return:
      <strong>${esc(dateToText(savedDate))}</strong>
    </div>

    <div style="color:#70ffb1;margin-top:6px">
      New Return:
      <strong>${esc(dateToText(next))}</strong>
    </div>
  `;

  el.button.disabled=false;
}

async function extendRental(slot){
  if(!selectedGameId)return;

  const game=gameCache.get(selectedGameId);
  const el=extensionElements(slot);

  if(!game||game.status==="upcoming")return;
  if(jdr10HasSales(game)){jdrNotice("Use Renters & PSN to extend existing rentals.");return;}

  const fields=slotFields(slot);

  if(getSlotStatus(game,slot)!=="currently-rented"){
    jdrNotice("This slot is not currently rented.");
    return;
  }

  if(jdr109bExact(game[fields.date])!==null){jdrNotice("Use Renters & PSN to extend a timed rental.");return;}
  const oldDate=dateToInput(game[fields.date]);

  if(!oldDate||oldDate!==el.date.value){
    jdrNotice(
      "Please save or reload the current return date before extending."
    );
    return;
  }

  const period=el.period.value;
  const newDate=getExtendedDate(oldDate,period);

  if(!newDate){
    jdrNotice("Invalid return date.");
    return;
  }

  const label=slot==="trophy"?"Trophy":"Non-Trophy";
  const duration=period==="week"?"1 Week":"1 Month";

  if(!await jdrConfirm(
    "Please confirm payment has been received.\n\n"+
    "Game: "+(game.name||game.title)+"\n"+
    "Slot: "+label+"\n"+
    "Extension: "+duration+"\n"+
    "Old Return: "+dateToText(oldDate)+"\n"+
    "New Return: "+dateToText(newDate)+"\n\n"+
    "Save extension to Firebase?"
  ))return;

  el.button.disabled=true;

  try{
    const otherSlot=
      slot==="trophy"?"nonTrophy":"trophy";

    const otherStatus=getSlotStatus(game,otherSlot);

    const updates={
      [fields.status]:"currently-rented",
      [fields.date]:dateToText(newDate),
      status:derivedGameStatus(
        slot==="trophy"
          ?"currently-rented"
          :otherStatus,
        slot==="nonTrophy"
          ?"currently-rented"
          :otherStatus,
        game.status
      )
    };

    await commitActivity(
      "extension",
      selectedGameId,
      game,
      `${duration}: ${dateToText(oldDate)} → ${dateToText(newDate)}`,
      {action:"update",data:updates},
      label
    );

    closeModal("manageModal");

    await loadAdminGames();
    await psnSyncFromGames();
    await loadActivityHistory();

    jdrNotice(
      "✅ Rental extended successfully!\n\n"+
      label+" Slot\nNew Return Date: "+
      dateToText(newDate)
    );

  }catch(error){
    console.error(error);
    jdrNotice("Unable to save rental extension.");
  }finally{
    el.button.disabled=false;
  }
}

$("extendTrophy").addEventListener(
  "click",
  ()=>extendRental("trophy")
);

$("extendNonTrophy").addEventListener(
  "click",
  ()=>extendRental("nonTrophy")
);

for(const slot of ["trophy","nonTrophy"]){
  const el=extensionElements(slot);

  el.period.addEventListener(
    "change",
    ()=>updateExtensionPreview(slot)
  );

  el.date.addEventListener(
    "change",
    ()=>updateManageSlotUI(slot)
  );

  el.status.addEventListener(
    "change",
    ()=>updateManageSlotUI(slot)
  );
}

/* UPCOMING GAME CHECKBOX */

for(const prefix of ["newGameStatus","manageStatus"]){
  $(prefix+"Upcoming").addEventListener("change",()=>{
    $(prefix).value=
      $(prefix+"Upcoming").checked
        ?"upcoming"
        :"available";

    if(prefix==="manageStatus"){
      updateManageSlotUI("trophy");
      updateManageSlotUI("nonTrophy");
    }
  });
}

/* ADD NEW GAME */

$("addGameButton").addEventListener("click",()=>{
  fillMediaForm("new",{});
  // RENTPLAY PH uses the same game prices; no separate pricing form.
  coverData.new=null;
  $("newGameCover").value="";
  $("newGameCoverHint").textContent="Choose a photo. It will be resized automatically before saving.";
  showCover("new","");
  openModal("addGameModal");
});

$("saveNewGame").addEventListener("click",async()=>{
  const btn=$("saveNewGame");

  try{
    const title=$("newGameTitle").value.trim();
    const genre=$("newGameGenre").value.trim();
    if($("newGameCover").files.length && !coverData.new)
      throw Error("Please wait for the cover to finish processing.");
    const image=coverData.new||$("newGameImage").value.trim();

    if(!title||!genre||!image){
      throw Error(
        "Please enter title, genre, and image."
      );
    }

    const data={...formGameData("new"),...mediaFromForm("new")};

    const gameId=title.toLowerCase()
      .replace(/[^a-z0-9]+/g,"-")
      .replace(/^-|-$/g,"");

    if(!gameId){
      throw Error("Invalid game title.");
    }

    const existing=await getDocFromServer(doc(db,"games",gameId));

    if(existing.exists()){
      throw Error(
        "A game with this title already exists."
      );
    }

    const game={
      title,
      name:title,
      genre,
      type:genre.toLowerCase(),
      image,
      meta:"PS5 • Digital rental",
      ...data
    };

    btn.disabled=true;

    await commitActivity(
      "game-added",
      gameId,
      game,
      "New game added",
      {action:"create",data:game}
    );

    closeModal("addGameModal");

    await loadAdminGames();
    await psnSyncFromGames();
    await loadActivityHistory();

    jdrNotice("New game added successfully! 🎮");

  }catch(error){
    console.error(error);
    jdrNotice(error.message||"Unable to add game.");
  }finally{
    btn.disabled=false;
  }
});

/* DELETE GAME */

$("deleteGame").addEventListener("click",async()=>{
  if(!selectedGameId)return;
  if(jdr10HasSales(gameCache.get(selectedGameId))){jdrNotice("Permanent sales exist. Game cannot be deleted.");return;}

  if(!await jdrConfirm("Delete this game permanently?")){
    return;
  }

  try{
    const oldGame=gameCache.get(selectedGameId);

    await commitActivity(
      "game-deleted",
      selectedGameId,
      oldGame,
      "Game removed from catalog",
      {action:"delete"}
    );

    selectedGameId=null;

    closeModal("manageModal");

    await loadAdminGames();
    await psnSyncFromGames();
    await loadActivityHistory();

    jdrNotice("Game deleted successfully.");

  }catch(error){
    console.error(error);
    jdrNotice("Unable to delete game.");
  }
});

/* WAITING LIST */

async function loadWaitingList(startupReads=null){
  const container=$("waitingListContainer");

  container.textContent="Loading reservations...";

  try{
    const snapshot=await jdrStartupRead(startupReads,"waitingList");

    // Read-only waiting-list display. Never scan each record with getDoc on opening.
    const reservations=snapshot.docs.map(d=>({
      id:d.id,
      ...d.data()
    }));

    reservations.sort((a,b)=>
      (a.createdAt?.seconds||0)-
      (b.createdAt?.seconds||0)
    );

    if(!reservations.length){
      container.textContent=
        "No reservations yet. 🎮";
      return;
    }

    const groups={};

    for(const r of reservations){
      const name=
        r.gameName||
        r.gameId||
        "Unknown Game";

      if(!groups[name]){
        groups[name]={
          trophy:[],
          nonTrophy:[]
        };
      }

      const account=String(
        r.accountType||""
      ).toLowerCase().replace(/[\s-]/g,"");

      if(account.includes("non")){
        groups[name].nonTrophy.push(r);
      }else{
        groups[name].trophy.push(r);
      }
    }

    container.innerHTML="";

    for(const [name,lists] of Object.entries(groups)){
      const group=document.createElement("div");
      group.className="waiting-group";

      const toggle=document.createElement("button");
      toggle.className="waiting-toggle";

      toggle.textContent=
        `🎮 ${name} — ${
          lists.trophy.length+
          lists.nonTrophy.length
        } Waiting`;

      const panel=document.createElement("div");
      panel.className="waiting-panel";

      const columns=document.createElement("div");
      columns.className="waiting-columns";

      for(const [slot,items] of [
        ["🏆 TROPHY",lists.trophy],
        ["🎮 NON-TROPHY",lists.nonTrophy]
      ]){
        const column=document.createElement("div");
        const heading=document.createElement("h4");

        heading.textContent=
          `${slot} (${items.length})`;

        column.appendChild(heading);

        if(!items.length){
          const empty=document.createElement("p");
          empty.textContent="No reservations";
          column.appendChild(empty);
        }

        items.forEach((r,index)=>{
          const card=document.createElement("div");
          card.className="waiting-item";

          const date=r.createdAt?.toDate
            ?r.createdAt.toDate().toLocaleString("en-PH")
            :"Not available";

          const number=document.createElement("small");
          number.textContent=`WAITING #${index+1}`;

          const customer=document.createElement("strong");
          customer.textContent=
            r.customerName||"Unknown Customer";

          const details=document.createElement("div");
          details.textContent=
            `${r.rentalPeriod||"N/A"} • ${date}`;

          const source=document.createElement("div");
          source.style.cssText="display:inline-block;margin:7px 0;padding:5px 9px;border-radius:8px;background:#16345c;color:#c8e4ff;font-weight:700;font-size:11px";
          const brand=String(r.source||"").trim().toLowerCase();
          source.textContent=brand==="rentplay-ph"?"🌐 RENTPLAY PH":brand==="jdigitalsrental"?"🌐 JDIGITALSRENTAL":"🌐 Unverified Source";
          if(brand==="rentplay-ph"){source.style.background="#39245c";source.style.color="#e4caff";}
          else if(brand!=="jdigitalsrental"){source.style.background="#303846";source.style.color="#d0d5df";}

          const remove=document.createElement("button");
          remove.textContent="🗑 Delete";

          remove.addEventListener("click",async()=>{
            if(!await jdrConfirm(
              "Delete this waiting-list reservation?"
            ))return;

            try{
              remove.disabled=true;

              const batch=writeBatch(db);
              batch.delete(doc(db,"waitingList",r.id));
              batch.delete(doc(db,"publicWaitingList",r.id));
              await batch.commit();

              await loadWaitingList();
              await loadAdminGames();

            }catch(error){
              console.error(error);
              jdrNotice("Unable to delete reservation.");
              remove.disabled=false;
            }
          });

          card.append(
            number,
            customer,
            details,
            source,
            remove
          );

          column.appendChild(card);
        });

        columns.appendChild(column);
      }

      panel.appendChild(columns);

      toggle.addEventListener("click",()=>{
        panel.style.display=
          panel.style.display==="block"
            ?"none"
            :"block";
      });

      group.append(toggle,panel);
      container.appendChild(group);
    }

  }catch(error){
    console.error(error);
    container.textContent=
      "Unable to load reservations.";
  }
}

async function showWaitingList(){
  openModal("waitingListModal");
  await loadWaitingList();
}

$("waitingListCard").addEventListener(
  "click",
  showWaitingList
);

$("waitingListCard").addEventListener("keydown",e=>{
  if(e.key==="Enter"||e.key===" "){
    e.preventDefault();
    showWaitingList();
  }
});

/* Open compact customer management panels */
$("openReviewsPanel").addEventListener("click",()=>openModal("reviewsManagementModal"));
$("openBlacklistPanel").addEventListener("click",()=>openModal("blacklistManagementModal"));
/* MODALS AND AUTH */

for(const [button,modal] of [
  ["closeAddGameModal","addGameModal"],
  ["closeManageModal","manageModal"],
  ["closeWaitingListModal","waitingListModal"],
  ["closeReviewsPanel","reviewsManagementModal"],
  ["closeBlacklistPanel","blacklistManagementModal"]
]){
  $(button).addEventListener(
    "click",
    ()=>closeModal(modal)
  );

  $(modal).addEventListener("click",event=>{
    if(event.target===$(modal)){
      closeModal(modal);
    }
  });
}


/* V6.8: One bounded listener, no background collection polling. */
let jdrNotifyUnsubscribe=null;
let jdrNotifyDocs=[];
let jdrNotifyInitialized=false;
const jdrNotifySeenKey='jdr-waiting-notify-seen-v68';
function jdrNotifySeen(){try{return new Set(JSON.parse(localStorage.getItem(jdrNotifySeenKey)||'[]'));}catch{return new Set();}}
function jdrRenderNotifications(){
 const seen=jdrNotifySeen();const fresh=jdrNotifyDocs.filter(x=>!seen.has(x.id));
 document.getElementById('jdrNotifyCount').textContent=String(fresh.length);
 const box=document.getElementById('jdrNotifyItems');box.replaceChildren();
 if(!fresh.length){box.textContent='No unread requests.';return;}
 fresh.forEach(r=>{
  const el=document.createElement('div');el.className='jdr-notify-item';
  const heading=document.createElement('strong');heading.textContent='🎮 '+String(r.gameName||r.gameId||'Game request');
  const info=document.createElement('small');info.textContent='👤 '+String(r.name||r.customerName||r.renterName||'Customer')+' • '+String(r.accountType||'Account not specified')+' • '+String(r.period||r.rentalPeriod||'');
  el.append(heading,info);box.append(el);
 });
}
function jdrStartWaitingNotifications(){
 if(jdrNotifyUnsubscribe)return;
 document.getElementById('jdrNotifyDock').hidden=false;
 const button=document.getElementById('jdrNotifyButton');
 button.onclick=()=>document.getElementById('jdrNotifyPanel').classList.toggle('active');
 document.getElementById('jdrNotifyRead').onclick=()=>{
  const seen=jdrNotifySeen();jdrNotifyDocs.forEach(x=>seen.add(x.id));
  localStorage.setItem(jdrNotifySeenKey,JSON.stringify([...seen].slice(-500)));
  jdrRenderNotifications();
 };
 // Limit to 20 most recently created entries, avoiding a listener over the entire collection.
 jdrNotifyUnsubscribe=onSnapshot(query(collection(db,'waitingList'),orderBy('createdAt','desc'),limit(20)),snap=>{
  jdrNotifyDocs=snap.docs.map(d=>({id:d.id,...d.data()}));
  if(!jdrNotifyInitialized){
   jdrNotifyInitialized=true;
   // First open establishes a baseline; only later arrivals count as new.
   const seen=jdrNotifySeen();jdrNotifyDocs.forEach(x=>seen.add(x.id));
   localStorage.setItem(jdrNotifySeenKey,JSON.stringify([...seen].slice(-500)));
  }
  jdrRenderNotifications();
 },error=>{document.getElementById('jdrNotifyItems').textContent='Unable to load notifications: '+error.message;});
}

/* LOGOUT */

$("logoutButton").addEventListener("click",async()=>{
  await signOut(auth);
  location.href="admin-login.html";
});


/* PHASE 3 — read-only business insights, no additional Firestore writes */
async function loadBusinessOverview(startupReads=null){
  const alertBox=$("bizAlerts"), popularBox=$("bizPopular");
  try{
    const [waitSnap,gameSnap,activitySnap]=await Promise.all([
      jdrStartupRead(startupReads,"waitingList"),
      jdrStartupRead(startupReads,"games"),
      jdrStartupRead(startupReads,"rentalActivity")
    ]);
    const games=gameSnap.docs.map(d=>({id:d.id,...d.data()}));
    const waiting=waitSnap.docs.map(d=>({id:d.id,...d.data()}));
    const activity=activitySnap.docs.map(d=>d.data());
    const counts=new Map();
    const norm=x=>String(x||"").trim().toLowerCase();
    const accountSlot=x=>norm(x).replace(/[\s-]/g,"").includes("non")?"nonTrophy":"trophy";
    for(const r of waiting){
      const game=games.find(g=>r.gameId===g.id)||games.find(g=>norm(gameName(g))===norm(r.gameName));
      const key=game?.id||norm(r.gameId||r.gameName)||"unknown";
      if(!counts.has(key))counts.set(key,{game,gameLabel:game?gameName(game):String(r.gameName||r.gameId||"Unknown Game"),total:0,trophy:0,nonTrophy:0});
      const item=counts.get(key);
      item.total++;
      item[accountSlot(r.accountType)]++;
    }
    $("bizWaiting").textContent=waiting.length;
    $("bizDemandGames").textContent=counts.size;
    $("bizExtensions").textContent=activity.filter(a=>a.type==="extension").length;
    $("bizReturns").textContent=activity.filter(a=>a.type==="return").length;
    const ranked=[...counts.values()].sort((a,b)=>b.total-a.total||a.gameLabel.localeCompare(b.gameLabel));
    popularBox.replaceChildren();
    if(!ranked.length)popularBox.textContent="No waiting-list requests yet.";
    ranked.slice(0,10).forEach((r,i)=>{
      const row=document.createElement("div");row.className="business-row";
      const strong=document.createElement("strong");strong.textContent=`${i+1}. ${r.gameLabel} — ${r.total} request(s)`;
      const small=document.createElement("small");small.textContent=`🏆 Trophy: ${r.trophy} • 🎮 Non-Trophy: ${r.nonTrophy}`;
      row.append(strong,small);popularBox.append(row);
    });
    alertBox.replaceChildren();
    let alerts=0;
    for(const r of ranked){
      if(!r.game||r.game.status==="upcoming")continue;
      for(const slot of ["trophy","nonTrophy"]){
        if(!r[slot]||getSlotStatus(r.game,slot)!=="available")continue;
        alerts++;
        const row=document.createElement("div");row.className="business-row";
        const label=slot==="trophy"?"🏆 Trophy":"🎮 Non-Trophy";
        const strong=document.createElement("strong");strong.textContent=`🟢 ${r.gameLabel} — ${label} AVAILABLE`;
        const small=document.createElement("small");small.textContent=`${r[slot]} waiting request(s). Check queue order before contacting customers.`;
        const btn=document.createElement("button");btn.type="button";btn.textContent="📋 Open Waiting List";
        btn.addEventListener("click",()=>{openModal("waitingListModal");loadWaitingList().catch(console.error)});
        row.append(strong,small,btn);alertBox.append(row);
      }
    }
    if(!alerts)alertBox.textContent="✅ No available slots with waiting customers right now.";
  }catch(error){
    console.error("Business overview:",error);
    alertBox.textContent="Unable to load business alerts. Check Firestore permissions.";
    popularBox.textContent="Unable to load rankings.";
  }
}
$("bizRefresh").addEventListener("click",loadBusinessOverview);


/* PHASE 4 — FACEBOOK RECOMMENDATIONS ADMIN */
let reviewCache=new Map();
const reviewMessage=(msg)=>{$("reviewMessage").textContent=msg;};
function reviewReset(){
  $("reviewForm").reset();
  $("reviewEditId").value="";
  $("reviewSaveBtn").textContent="💾 Save Review";
}
function reviewSafeUrl(value){
  const raw=String(value||"").trim();
  if(!raw)return "";
  const url=new URL(raw);
  if(url.protocol!=="https:" || !/(^|\.)facebook\.com$/.test(url.hostname.toLowerCase()) &&
     !/(^|\.)fb\.com$/.test(url.hostname.toLowerCase()))
    throw Error("Use an HTTPS Facebook review or Page URL.");
  return url.href;
}
async function loadAdminReviews(){
  const list=$("reviewList");
  try{
    const snap=await getDocs(collection(db,"reviews"));
    const reviews=snap.docs.map(d=>({id:d.id,...d.data()}));
    reviewCache=new Map(reviews.map(r=>[r.id,r]));
    reviews.sort((a,b)=>(b.createdAt?.seconds||0)-(a.createdAt?.seconds||0));
    list.replaceChildren();
    if(!reviews.length){list.textContent="No reviews added yet.";return;}
    for(const r of reviews){
      const row=document.createElement("div");row.className="review-entry";
      const name=document.createElement("strong");name.textContent=r.customerName||"Unnamed";
      const status=document.createElement("span");status.className="review-badge";
      status.textContent=r.published?" · 🟢 Published":" · ⚪ Unpublished";
      const body=document.createElement("p");body.textContent=r.text||"";
      const actions=document.createElement("div");actions.className="review-actions";
      const edit=document.createElement("button");edit.textContent="✏️ Edit";
      edit.onclick=()=>{
        $("reviewEditId").value=r.id;
        $("reviewCustomerName").value=r.customerName||"";
        $("reviewText").value=r.text||"";
        $("reviewSourceUrl").value=r.sourceUrl||"";
        $("reviewPublished").checked=r.published===true;
        $("reviewSaveBtn").textContent="💾 Update Review";
        openModal("reviewsManagementModal");$("reviewManagement").scrollIntoView({behavior:"smooth"});
      };
      const toggle=document.createElement("button");
      toggle.textContent=r.published?"Unpublish":"Publish";
      toggle.onclick=async()=>{
        try{
          toggle.disabled=true;
          await updateDoc(doc(db,"reviews",r.id),{published:!r.published,updatedAt:serverTimestamp()});
          await loadAdminReviews();
        }catch(e){jdrNotice("Unable to update review: "+e.message);toggle.disabled=false;}
      };
      const del=document.createElement("button");del.className="danger";del.textContent="🗑️ Delete";
      del.onclick=async()=>{
        if(!await jdrConfirm("Permanently delete this review by "+(r.customerName||"customer")+"?"))return;
        try{del.disabled=true;await deleteDoc(doc(db,"reviews",r.id));reviewReset();await loadAdminReviews();}
        catch(e){jdrNotice("Unable to delete review: "+e.message);del.disabled=false;}
      };
      actions.append(edit,toggle,del);
      row.append(name,status,body,actions);
      if(r.sourceUrl){
        const link=document.createElement("a");link.href=r.sourceUrl;
        link.target="_blank";link.rel="noopener noreferrer";link.textContent="↗ View on Facebook";
        row.append(link);
      }
      list.append(row);
    }
  }catch(e){list.textContent="Unable to load reviews: "+e.message;}
}
$("reviewForm").addEventListener("submit",async(e)=>{
  e.preventDefault();
  const button=$("reviewSaveBtn");
  try{
    if(auth.currentUser?.uid!=="4APTlwgwMTNSsdpp76jWwDiEZxp1")throw Error("Admin sign-in required.");
    const customerName=$("reviewCustomerName").value.trim();
    const reviewText=$("reviewText").value.trim();
    if(!customerName||!reviewText)throw Error("Customer name and review text are required.");
    const data={
      customerName,text:reviewText,sourceUrl:reviewSafeUrl($("reviewSourceUrl").value),
      published:$("reviewPublished").checked,source:"Facebook Recommendation",
      updatedAt:serverTimestamp()
    };
    button.disabled=true;reviewMessage("Saving review…");
    const id=$("reviewEditId").value;
    if(id)await updateDoc(doc(db,"reviews",id),data);
    else await setDoc(doc(collection(db,"reviews")),{...data,createdAt:serverTimestamp()});
    reviewReset();reviewMessage("✅ Review saved successfully.");
    await loadAdminReviews();
  }catch(err){reviewMessage("❌ "+err.message);}
  finally{button.disabled=false;}
});
$("reviewCancelEdit").addEventListener("click",reviewReset);
$("reviewReload").addEventListener("click",loadAdminReviews);


/* CUSTOMER VERIFICATION — per waiting request + safety record; admin-only */
let safetyAlertLoading=false;
function verificationKey(waitId,safetyId){
  // A stable, collision-resistant Firestore document ID for this specific pair.
  return encodeURIComponent(waitId)+"__"+encodeURIComponent(safetyId);
}
function verificationTime(value){
  return value?.toDate?.()?.toLocaleString("en-PH",{timeZone:"Asia/Manila"})||"Pending";
}
async function setCustomerVerification(request,record,decision){
  if(auth.currentUser?.uid!==ADMIN_UID)throw Error("Admin sign-in required.");
  const isConfirmed=decision==="confirmed";
  const promptText=isConfirmed
    ?"CONFIRMED MATCH: You have checked the Facebook profile or other reliable evidence and verified this is the same customer. Enter a brief verification reason:"
    :"DIFFERENT PERSON: You have verified this waiting-list renter is NOT the person in the safety record. Enter a brief verification reason:";
  const reason=prompt(promptText);
  if(reason===null)return;
  if(!reason.trim()||reason.trim().length<8){jdrNotice("Please enter a reason of at least 8 characters.");return;}
  if(!await jdrConfirm((isConfirmed?"Confirm identity match":"Mark as a different person")+" for this specific waiting-list request?\nThis will be recorded in private verification history."))return;
  const key=verificationKey(request.id,record.id);
  const ref=doc(db,"customerVerifications",key);
  const existing=await getDoc(ref);
  const batch=writeBatch(db);
  batch.set(ref,{
    waitingId:request.id,safetyId:record.id,
    customerName:String(request.customerName||""),
    safetyName:String(record.customerName||""),
    gameName:String(request.gameName||request.gameId||""),
    decision,reason:reason.trim().slice(0,1000),
    verifiedBy:auth.currentUser.uid,
    updatedAt:serverTimestamp(),
    ...(!existing.exists()?{createdAt:serverTimestamp()}:{})
  },{merge:true});
  batch.set(doc(collection(db,"customerVerificationHistory")),{
    waitingId:request.id,safetyId:record.id,
    customerName:String(request.customerName||""),
    decision,reason:reason.trim().slice(0,1000),
    verifiedBy:auth.currentUser.uid,createdAt:serverTimestamp()
  });
  await batch.commit();
  await refreshCustomerSafetyAlerts();
}
async function refreshCustomerSafetyAlerts(startupReads=null){
  if(safetyAlertLoading||auth.currentUser?.uid!==ADMIN_UID)return;
  safetyAlertLoading=true;
  const target=$("customerSafetyAlerts");
  try{
    const [safetySnap,waitingSnap,verificationSnap,historySnap]=await Promise.all([
      jdrStartupRead(startupReads,"customerSafety"),
      jdrStartupRead(startupReads,"waitingList"),
      getDocs(collection(db,"customerVerifications")),
      getDocs(collection(db,"customerVerificationHistory"))
    ]);
    const records=safetySnap.docs.map(d=>({id:d.id,...d.data()}))
      .filter(r=>["warning","blacklisted"].includes(r.status));
    const waiting=waitingSnap.docs.map(d=>({id:d.id,...d.data()}));
    const decisions=new Map(verificationSnap.docs.map(d=>[d.id,d.data()]));
    const history=historySnap.docs.map(d=>d.data());
    const byName=new Map();
    for(const r of records){
      const key=normalizeCustomerName(r.customerName);
      if(!key)continue;
      if(!byName.has(key))byName.set(key,[]);
      byName.get(key).push(r);
    }
    const matches=[];
    for(const request of waiting){
      const name=String(request.customerName||"").trim();
      if(!name)continue;
      for(const record of byName.get(normalizeCustomerName(name))||[]){
        const key=verificationKey(request.id,record.id);
        const decision=decisions.get(key);
        // Re-verify if the request or safety-record name has changed.
        const current=decision&&normalizeCustomerName(decision.customerName)===normalizeCustomerName(name)
          &&normalizeCustomerName(decision.safetyName)===normalizeCustomerName(record.customerName);
        matches.push({request,record,name,decision:current?decision:null});
      }
    }
    matches.sort((a,b)=>{
      const rank=m=>m.decision?.decision==="confirmed"?0:m.decision?.decision==="different"?2:1;
      return rank(a)-rank(b)||(a.record.status==="blacklisted"?-1:1)-(b.record.status==="blacklisted"?-1:1);
    });
    target.replaceChildren();
    if(!matches.length){
      const p=document.createElement("p");p.className="priority-empty";
      p.textContent="🛡️ No exact-name warning/blacklist matches in the waiting list.";
      target.append(p);return;
    }
    const summary=document.createElement("p");summary.style.color="#ffda86";
    const pending=matches.filter(m=>!m.decision).length;
    const confirmed=matches.filter(m=>m.decision?.decision==="confirmed").length;
    const different=matches.filter(m=>m.decision?.decision==="different").length;
    summary.textContent=`🛡️ ${pending} unverified • ${confirmed} confirmed match(es) • ${different} verified different person(s).`;
    target.append(summary);
    for(const {request,record,name,decision} of matches){
      const row=document.createElement("div");row.className="priority-item";
      const info=document.createElement("div");
      const title=document.createElement("strong");
      const confirmedMatch=decision?.decision==="confirmed";
      const differentPerson=decision?.decision==="different";
      title.style.color=differentPerson?"#70ffb1":confirmedMatch?"#ff9292":record.status==="blacklisted"?"#ff9b9b":"#ffda86";
      title.textContent=(differentPerson?"🟢 VERIFIED DIFFERENT PERSON":confirmedMatch?"🔴 CONFIRMED CUSTOMER MATCH":record.status==="blacklisted"?"🔴 POSSIBLE BLACKLIST MATCH":"🟡 POSSIBLE WARNING MATCH")+" — "+name;
      const detail=document.createElement("small");
      detail.textContent="Requested game: "+String(request.gameName||request.gameId||"Not specified")+
        " • Slot: "+String(request.accountType||"Not specified")+
        " • Safety status: "+record.status+" • "+(differentPerson?"Verified as different individual.":confirmedMatch?"Identity confirmed by admin.":"Name match only; verify identity.");
      info.append(title,detail);
      if(decision){
        const meta=document.createElement("div");meta.className="verify-history";
        meta.textContent="Latest verification: "+verificationTime(decision.updatedAt)+" • Reason: "+(decision.reason||"");
        info.append(meta);
      }
      const actions=document.createElement("div");actions.className="verify-actions";
      const view=document.createElement("button");view.type="button";view.textContent="🔎 View Record";
      view.addEventListener("click",()=>{$("blacklistSearch").value=name;renderBlacklist();openModal("blacklistManagementModal");$("blacklistManagement").scrollIntoView({behavior:"smooth"});});
      const safe=document.createElement("button");safe.type="button";safe.className="verify-safe";safe.textContent="🟢 Different Person";
      const confirmBtn=document.createElement("button");confirmBtn.type="button";confirmBtn.className="verify-danger";confirmBtn.textContent="🔴 Confirm Match";
      for(const [button,value] of [[safe,"different"],[confirmBtn,"confirmed"]]){
        button.addEventListener("click",async()=>{
          safe.disabled=confirmBtn.disabled=true;
          try{await setCustomerVerification(request,record,value)}
          catch(e){jdrNotice("Unable to save verification: "+e.message)}
          finally{safe.disabled=confirmBtn.disabled=false}
        });
      }
      actions.append(view,safe,confirmBtn);
      row.append(info,actions);target.append(row);
    }
    const historyHeading=document.createElement("details");
    historyHeading.style.marginTop="12px";
    const summaryEl=document.createElement("summary");summaryEl.textContent="📋 Verification History (latest 30)";
    summaryEl.style.cursor="pointer";historyHeading.append(summaryEl);
    history.sort((a,b)=>(b.createdAt?.seconds||0)-(a.createdAt?.seconds||0));
    if(!history.length){const empty=document.createElement("p");empty.textContent="No verification decisions yet.";historyHeading.append(empty)}
    for(const entry of history.slice(0,30)){
      const line=document.createElement("div");line.className="verify-history";
      line.textContent=verificationTime(entry.createdAt)+" • "+(entry.customerName||"Customer")+" • "+
        (entry.decision==="confirmed"?"Confirmed match":"Different person")+" • "+(entry.reason||"");
      historyHeading.append(line);
    }
    target.append(historyHeading);
  }catch(error){
    console.error("Customer safety verification check:",error);
    target.textContent="⚠️ Unable to load customer safety verification. Check Firestore permissions for customerVerifications and customerVerificationHistory. "+(error.code||"");
  }finally{safetyAlertLoading=false;}
}

/* CUSTOMER SAFETY — ADMIN ONLY; manual review, no public access */
let blacklistCache=[];
const normalizeCustomerName = v=>String(v||"").normalize("NFKC").trim().toLocaleLowerCase().replace(/\s+/g," ");
function safeBlacklistUrl(raw){
 const v=String(raw||"").trim();if(!v)return "";
 const u=new URL(v);
 if(u.protocol!=="https:")throw Error("Only HTTPS links are allowed.");
 return u.href;
}
function resetBlacklistForm(){
 $("blacklistForm").reset();$("blacklistEditId").value="";
 $("blacklistSave").textContent="💾 Save Customer Record";
}
const evidenceBlobs=new Set();
function evidenceShow(blob){const url=URL.createObjectURL(blob);evidenceBlobs.add(url);$("evidenceLightboxImage").src=url;$("evidenceLightbox").classList.add("active");}
$("evidenceLightboxClose").onclick=()=>{$("evidenceLightbox").classList.remove("active");$("evidenceLightboxImage").removeAttribute("src");for(const url of evidenceBlobs)URL.revokeObjectURL(url);evidenceBlobs.clear();};
async function loadEvidenceGallery(recordId,box){
 try{
  const snap=await getDocs(collection(db,"customerSafety",recordId,"evidence"));
  box.replaceChildren();
  if(snap.empty){const empty=document.createElement("small");empty.textContent="No screenshots yet.";box.append(empty);return;}
  for(const d of snap.docs){
   const e=d.data(),tile=document.createElement("div");tile.className="evidence-tile";
   const img=document.createElement("img");img.alt="Private evidence screenshot";img.loading="lazy";
   const label=document.createElement("small");label.textContent=(e.name||"Screenshot")+" • "+(e.createdAt?.toDate?.()?.toLocaleDateString("en-PH")||"Saved");
   const open=document.createElement("button");open.type="button";open.textContent="🔎 View";
   const remove=document.createElement("button");remove.type="button";remove.textContent="🗑️ Delete";
   let cached=null;
   const fetchImage=async()=>{if(!cached)cached=await getBlob(storageRef(evidenceStorage,e.path));return cached;};
   open.onclick=async()=>{try{evidenceShow(await fetchImage());}catch(err){jdrNotice("Cannot open evidence: "+err.message);}};
   remove.onclick=async()=>{if(!await jdrConfirm("Permanently delete this screenshot?"))return;try{remove.disabled=true;await deleteObject(storageRef(evidenceStorage,e.path));await deleteDoc(d.ref);await loadEvidenceGallery(recordId,box);}catch(err){jdrNotice("Delete failed: "+err.message);remove.disabled=false;}};
   tile.append(img,label,open,remove);box.append(tile);
   fetchImage().then(blob=>{if(img.isConnected){const url=URL.createObjectURL(blob);img.src=url;img.addEventListener("load",()=>URL.revokeObjectURL(url),{once:true});}}).catch(()=>{img.alt="Preview unavailable — tap View";});
  }
 }catch(err){box.textContent="⚠️ Evidence unavailable: "+err.message;}
}
async function uploadEvidenceFiles(recordId,files,button){
 const status=$("blacklistUploadStatus");button.disabled=true;
 try{
  if(auth.currentUser?.uid!==ADMIN_UID)throw Error("Admin sign-in required.");
  for(let i=0;i<files.length;i++){
   const f=files[i];
   if(!["image/jpeg","image/png","image/webp"].includes(f.type))throw Error("Only JPG, PNG, and WebP screenshots are allowed.");
   if(f.size>5*1024*1024)throw Error(f.name+" is over 5 MB.");
   status.textContent=`Uploading ${i+1} of ${files.length}: ${f.name}`;
   const id=doc(collection(db,"customerSafety",recordId,"evidence")).id;
   const ext=f.type==="image/png"?"png":f.type==="image/webp"?"webp":"jpg";
   const path=`blacklistEvidence/${recordId}/${id}.${ext}`;
   await uploadBytes(storageRef(evidenceStorage,path),f,{contentType:f.type,customMetadata:{ownerUid:ADMIN_UID}});
   try{await setDoc(doc(db,"customerSafety",recordId,"evidence",id),{path,name:f.name.slice(0,120),size:f.size,createdAt:serverTimestamp()});}
   catch(err){await deleteObject(storageRef(evidenceStorage,path)).catch(()=>{});throw err;}
  }
  status.textContent=`✅ Uploaded ${files.length} screenshot(s) privately.`;$("blacklistFiles").value="";
  await loadBlacklist();
 }catch(err){status.textContent="❌ "+err.message;}finally{button.disabled=false;}
}
async function deleteAllEvidence(recordId){
 const snap=await getDocs(collection(db,"customerSafety",recordId,"evidence"));
 for(const d of snap.docs){const e=d.data();if(e.path)await deleteObject(storageRef(evidenceStorage,e.path));await deleteDoc(d.ref);}
}
function renderBlacklist(){
 const list=$("blacklistList");list.replaceChildren();
 const term=normalizeCustomerName($("blacklistSearch").value);
 const phone=jdr92Phone($('blacklistSearch').value);const filtered=blacklistCache.filter(r=>!term||normalizeCustomerName(r.customerName).includes(term)||(phone&&jdr92Phone(r.phoneNumber)===phone));
 const match=$("blacklistMatches");match.replaceChildren();
 if(term){
   const exact=blacklistCache.filter(r=>normalizeCustomerName(r.customerName)===term||(phone&&jdr92Phone(r.phoneNumber)===phone));
   const message=document.createElement("p");
   message.className=exact.some(r=>r.status==="blacklisted")?"blacklist-flag":"";
   message.textContent=exact.length
     ?`⚠️ ${exact.length} matching customer record(s). Possible match only — verify Facebook profile and rental history.`
     :"No exact name or phone match. This does not verify identity or guarantee good standing.";
   match.append(message);
 }
 if(!filtered.length){list.textContent="No matching customer records.";return;}
 for(const r of filtered){
   const row=document.createElement("article");row.className="blacklist-entry";
   const title=document.createElement("strong");
   title.className=r.status==="blacklisted"?"blacklist-flag":r.status==="warning"?"blacklist-warn":"";
   title.textContent=({blacklisted:"🔴 BLACKLISTED",warning:"🟡 WARNING",good:"🟢 GOOD STANDING"}[r.status]||"Record")+" — "+r.customerName;
   const info=document.createElement("small");info.textContent="Game: "+(r.gameName||"Not specified")+" • Reason: "+(r.reason||"Not specified");
   const date=document.createElement("small");date.textContent="Last updated: "+(r.updatedAt?.toDate?.()?.toLocaleString("en-PH")||"Pending");
   row.append(title,info,date);if(r.phoneNumber){const phone=document.createElement("small");phone.textContent="Mobile: "+r.phoneNumber;row.append(phone);}
   if(r.facebookUrl){const link=document.createElement("a");link.href=r.facebookUrl;link.textContent="↗ Facebook profile";link.target="_blank";link.rel="noopener noreferrer";row.append(link);}
   if(r.evidenceUrl){const link=document.createElement("a");link.href=r.evidenceUrl;link.textContent=" • ↗ Restricted evidence";link.target="_blank";link.rel="noopener noreferrer";row.append(link);}
   const gallery=document.createElement("div");gallery.className="evidence-gallery";
   const galleryHead=document.createElement("small");galleryHead.textContent="📸 Private Evidence Gallery";
   row.append(galleryHead,gallery);
   loadEvidenceGallery(r.id,gallery);
   const actions=document.createElement("div");actions.className="blacklist-actions";
   const edit=document.createElement("button");edit.type="button";edit.textContent="✏️ Edit";
   edit.onclick=()=>{
     $("blacklistEditId").value=r.id;$("blacklistName").value=r.customerName||"";$("jdr92SafetyPhone").value=r.phoneNumber||"";
     $("blacklistFacebook").value=r.facebookUrl||"";$("blacklistGame").value=r.gameName||"";
     $("blacklistStatus").value=r.status||"warning";$("blacklistReason").value=r.reason||"";
     $("blacklistEvidence").value=r.evidenceUrl||"";
     $("blacklistSave").textContent="💾 Update Record";
     openModal("blacklistManagementModal");$("blacklistManagement").scrollIntoView({behavior:"smooth"});
   };
   const del=document.createElement("button");del.type="button";del.textContent="🗑️ Delete";
   del.onclick=async()=>{
     if(!await jdrConfirm("Permanently delete the private record for "+r.customerName+"?"))return;
     try{del.disabled=true;await deleteAllEvidence(r.id);await deleteDoc(doc(db,"customerSafety",r.id));await loadBlacklist();await refreshCustomerSafetyAlerts();}
     catch(e){jdrNotice("Delete failed: "+e.message);del.disabled=false;}
   };
   const upload=document.createElement("button");upload.type="button";upload.textContent="📸 Upload to Google Drive";
   upload.onclick=()=>{const base=GOOGLE_DRIVE_UPLOAD_URL;if(!base||base.includes("PASTE_YOUR")){jdrNotice("Set GOOGLE_DRIVE_UPLOAD_URL in admin.html after deploying your Apps Script web app.");return;}const url=new URL(base);url.searchParams.set("customer",r.customerName||"");window.open(url.toString(),"_blank","noopener,noreferrer");};
   actions.append(edit,upload,del);row.append(actions);list.append(row);
 }
}
async function loadBlacklist(startupReads=null){
 try{
   const snap=await jdrStartupRead(startupReads,"customerSafety");
   blacklistCache=snap.docs.map(d=>({id:d.id,...d.data()}))
     .sort((a,b)=>(b.updatedAt?.seconds||0)-(a.updatedAt?.seconds||0));
   renderBlacklist();
 }catch(e){$("blacklistList").textContent="Unable to load private records: "+e.message;}
}
$("blacklistForm").addEventListener("submit",async e=>{
 e.preventDefault();const btn=$("blacklistSave");
 try{
   if(auth.currentUser?.uid!==ADMIN_UID)throw Error("Admin sign-in required.");
   const customerName=$("blacklistName").value.trim(),reason=$("blacklistReason").value.trim();
   if(!customerName||!reason)throw Error("Customer name and incident reason are required.");
   const rawPhone=$('jdr92SafetyPhone').value.trim(),phoneNumber=jdr92Phone(rawPhone);if(rawPhone&&!phoneNumber)throw Error('Invalid mobile number.');
   const data={customerName,phoneNumber,normalizedName:normalizeCustomerName(customerName),
     facebookUrl:safeBlacklistUrl($("blacklistFacebook").value),
     gameName:$("blacklistGame").value.trim(),status:$("blacklistStatus").value,
     reason,evidenceUrl:safeBlacklistUrl($("blacklistEvidence").value),
     updatedAt:serverTimestamp()};
   const id=$("blacklistEditId").value;btn.disabled=true;
   if(id)await updateDoc(doc(db,"customerSafety",id),data);
   else await setDoc(doc(collection(db,"customerSafety")),{...data,createdAt:serverTimestamp()});
   resetBlacklistForm();$("blacklistMessage").textContent="✅ Customer record saved privately.";
   await loadBlacklist();
   await refreshCustomerSafetyAlerts();
 }catch(err){$("blacklistMessage").textContent="❌ "+err.message;}
 finally{btn.disabled=false;}
});
$("blacklistReset").addEventListener("click",resetBlacklistForm);
$("blacklistReload").addEventListener("click",loadBlacklist);
$("blacklistSearch").addEventListener("input",renderBlacklist);


/* PRIVATE PSN ACCOUNTS + RENTERS (MANUAL + GAME SLOT AUTO-SYNC) */
let psnAccounts=[],psnRentals=[],psnHistory=[];
let jdrFinderLoadedAt=null; let jdrFinderLoading=0; let jdrFinderFailed=false;
const psnSlotLabel=s=>s==="trophy"?"🏆 Trophy":"🎮 Non-Trophy";
const psnGameTitle=id=>gameName(gameCache.get(id)||{name:"Unknown / deleted game"});
const psnOption=(value,label)=>{const o=document.createElement("option");o.value=value;o.textContent=label;return o;};
function psnMsg(id,msg){$(id).textContent=msg;}
function psnGameChoices(){
 const select=$("psnGames");const chosen=new Set([...select.selectedOptions].map(o=>o.value));select.replaceChildren();
 for(const [id,g] of [...gameCache].sort((a,b)=>gameName(a[1]).localeCompare(gameName(b[1])))){
  const o=psnOption(id,gameName(g));o.selected=chosen.has(id);select.append(o);
 }
}
// V10.10.2 — Game-first rental selection. All choices are derived from existing in-memory inventory.
function jdrGameFirstChoices(gameId=$('psnRentalGame').value, accountId=$('psnRentalAccount').value){
 const game=$('psnRentalGame'), account=$('psnRentalAccount');
 const scoped=jdrRentalsMounted&&jdrRentalScopeGameId;
 const ids=scoped?[jdrRentalScopeGameId]:[...gameCache.keys()].sort((a,b)=>psnGameTitle(a).localeCompare(psnGameTitle(b)));
 if(scoped)gameId=jdrRentalScopeGameId;
 game.replaceChildren(psnOption('','Select game first'));
 for(const id of ids){
  const count=psnAccounts.filter(a=>(a.gameIds||[]).includes(id)).length;
  game.append(psnOption(id,psnGameTitle(id)+' • '+count+' PSN account'+(count===1?'':'s')));
 }
 game.value=ids.includes(gameId)?gameId:'';
 // Keep scoped game selectable for form validation, but offer only that game.
 game.disabled=false;
 jdrGameFirstAccounts(accountId);
 jdr111Refresh();
}
function jdrGameFirstAccounts(accountId=$('psnRentalAccount').value){
 const gameId=$('psnRentalGame').value, select=$('psnRentalAccount');
 const owners=gameId?psnAccounts.filter(a=>(a.gameIds||[]).includes(gameId)).sort((a,b)=>(a.email||'').localeCompare(b.email||'')):[];
 select.replaceChildren(psnOption('',!gameId?'Choose game first':owners.length?'Select matching PSN email':'No PSN accounts linked'));
 const state=(a,slot)=>jdr10Sold(a,slot)?'Sold':jdr10Free(a,slot,psnRentals)?'Available':'Occupied';
 for(const a of owners){
  select.append(psnOption(a.id,(a.email||'No email')+(a.region?' • '+a.region:'')+' | T: '+state(a,'trophy')+' / NT: '+state(a,'nonTrophy')));
 }
 select.value=owners.some(a=>a.id===accountId)?accountId:'';
 select.disabled=!gameId||!owners.length;
 const hint=$('jdrGameFirstHint');
 if(hint)hint.textContent=!gameId?'Choose a game to see its linked PSN emails.':!owners.length?'No linked PSN account. Add this game to an account in PSN Management.':owners.length+' matching PSN account(s) • T = Trophy, NT = Non-Trophy. Slot labels use loaded records; verify before assigning.';
}
function psnAccountChoices(){jdrGameFirstChoices();}
function jdrGameFirstPrefill(gameId,accountId){jdrGameFirstChoices(gameId,accountId);jdrGameFirstClearVoucherCheck();}
function jdrGameFirstClearVoucherCheck(){
 if($('jdr110AdminResult'))$('jdr110AdminResult').textContent='';
 if($('jdr110AdminNoStack'))$('jdr110AdminNoStack').checked=false;
 jdr111Invalidate();jdr111Refresh();
}
function psnClearAccount(){
 $("psnAccountForm").reset();$("psnAccountEditId").value="";
 [...$("psnGames").options].forEach(o=>o.selected=false);$("psnAccountSave").textContent="💾 Save Account";
}
function psnClearRental(){
 $("psnRentalForm").reset();$("psnRentalEditId").value="";$("psnExtendAmount").value="";if($('jdr110AdminResult'))$('jdr110AdminResult').textContent='';
 $("psnRentalSave").textContent="💾 Save Assignment";
 if(jdrRentalsMounted){jdrGameFirstChoices(jdrRentalScopeGameId,'');jdrGameRentalFilter();}
 else jdrGameFirstChoices('','');
}
function psnLine(parent,tag,content){const e=document.createElement(tag);e.textContent=content;parent.append(e);return e;}
let psnLibraryView="table";
function psnLibraryEdit(accountId){
 closeModal("psnLibraryModal");openModal("psnManagementModal");
 const a=psnAccounts.find(x=>x.id===accountId);
 if(!a)return;
 $("psnAccountEditId").value=a.id;$("psnEmail").value=a.email;
 $("psnRegion").value=a.region||"";$("psnOnlineId").value=a.onlineId||"";
 $("psnNotes").value=a.notes||"";
 for(const o of $("psnGames").options)o.selected=(a.gameIds||[]).includes(o.value);
 $("psnAccountSave").textContent="💾 Update Account";
 $("psnAccountForm").scrollIntoView({block:"center"});
}
function psnLibraryRender(){
 const box=$("psnLibraryList");if(!box)return;box.replaceChildren();
 const q=$("psnLibrarySearch").value.trim().toLowerCase();
 const rows=psnAccounts.filter(a=>[a.email,a.region,a.onlineId,...(a.gameIds||[]).map(psnGameTitle)].join(" ").toLowerCase().includes(q));
 $("psnLibraryTable").setAttribute("aria-pressed",String(psnLibraryView==="table"));
 $("psnLibraryCards").setAttribute("aria-pressed",String(psnLibraryView==="cards"));
 $("psnLibrarySummary").textContent=`${rows.length} matching account(s) • ${psnAccounts.length} saved account(s) • ${new Set(psnAccounts.flatMap(a=>a.gameIds||[])).size} unique linked game(s)`;
 if(!rows.length){psnLine(box,"p","No saved PSN accounts match. Use Add Account to save one.");return;}
 const editButton=(a)=>{const b=document.createElement("button");b.type="button";b.className="library-action";b.textContent="✏️ Edit";b.onclick=()=>psnLibraryEdit(a.id);return b;};
 if(psnLibraryView==="cards"){
  const grid=document.createElement("div");grid.className="library-cards";
  for(const a of rows){
   const card=document.createElement("article");card.className="library-card";
   psnLine(card,"h3","📧 "+a.email);
   psnLine(card,"small","🌏 "+(a.region||"Region not set")+(a.onlineId?" • "+a.onlineId:""));
   psnLine(card,"small",`${(a.gameIds||[]).length} game(s) owned`);
   if(jdr10AnySold(a))psnLine(card,"small","👑 Sold: "+["trophy","nonTrophy"].filter(slot=>jdr10Sold(a,slot)).map(psnSlotLabel).join(" / "));
   const games=document.createElement("div");games.className="library-games";
   if(!(a.gameIds||[]).length)psnLine(games,"span","No games linked");
   for(const id of a.gameIds||[])psnLine(games,"span",psnGameTitle(id));
   card.append(games,editButton(a));grid.append(card);
  }
  box.append(grid);return;
 }
 const wrap=document.createElement("div");wrap.className="library-table-wrap";
 const table=document.createElement("table");table.className="library-table";
 const head=document.createElement("thead"),hr=document.createElement("tr");
 for(const h of ["PSN Email","Region","Games Owned","Total","Action"])psnLine(hr,"th",h);
 head.append(hr);table.append(head);
 const body=document.createElement("tbody");
 for(const a of rows){const tr=document.createElement("tr");
  psnLine(tr,"td",a.email);psnLine(tr,"td",a.region||"—");
  psnLine(tr,"td",((a.gameIds||[]).map(psnGameTitle).join(", ")||"No games linked")+(jdr10AnySold(a)?" • 👑 Sold: "+["trophy","nonTrophy"].filter(slot=>jdr10Sold(a,slot)).map(psnSlotLabel).join(" / "):""));
  psnLine(tr,"td",String((a.gameIds||[]).length));
  const td=document.createElement("td");td.append(editButton(a));tr.append(td);body.append(tr);
 }
 table.append(body);wrap.append(table);box.append(wrap);
}
$("openPsnLibrary").onclick=()=>{openModal("psnLibraryModal");psnLoad();};
$("closePsnLibrary").onclick=()=>closeModal("psnLibraryModal");
$("psnLibrarySearch").oninput=psnLibraryRender;
$("psnLibraryTable").onclick=()=>{psnLibraryView="table";psnLibraryRender();};
$("psnLibraryCards").onclick=()=>{psnLibraryView="cards";psnLibraryRender();};
$("psnLibraryRefresh").onclick=psnLoad;
$("psnLibraryAdd").onclick=()=>{closeModal("psnLibraryModal");psnClearAccount();openModal("psnManagementModal");$("psnAccountForm").scrollIntoView({block:"center"});};
function psnRender(){
 const box=$("psnAccountList");box.replaceChildren();
 const q=$("psnSearch").value.trim().toLowerCase();
 const mode=$("psnSearchMode").value;
 const matches=psnAccounts.filter(a=>{
  if(!q)return true;
  if(mode==="email")return (a.email||"").toLowerCase().includes(q);
  return (a.gameIds||[]).some(id=>psnGameTitle(id).toLowerCase().includes(q));
 });
 if(!matches.length)psnLine(box,"p","No matching PSN accounts. Add one above.");
 for(const a of matches){
  const card=document.createElement("div");card.className="psn-entry";
  psnLine(card,"strong","📧 "+a.email);psnLine(card,"small","🌏 "+(a.region||"Region not set")+(a.onlineId?" • PSN ID: "+a.onlineId:""));
  psnLine(card,"small","🎮 Games: "+(a.gameIds||[]).map(psnGameTitle).join(", "));
  const slotBadges=document.createElement('div');slotBadges.className='jdr102-slot-row';
  for(const slot of ['trophy','nonTrophy']){const sold=jdr10Sold(a,slot),free=jdr10Free(a,slot,psnRentals);const chip=psnLine(slotBadges,'span',psnSlotLabel(slot)+' • '+(sold?'PERMANENTLY SOLD':free?'AVAILABLE':'OCCUPIED'));chip.className='jdr102-chip '+(sold?'jdr102-sold':free?'jdr102-free':'jdr102-busy');}
  card.append(slotBadges);if(jdr10AnySold(a))psnLine(card,'small','Account identity protected. Buyer details in Private Sales History (manual load).');
  if(a.notes)psnLine(card,"small","📝 "+a.notes);
  const actions=document.createElement("div");actions.className="psn-actions";
  const edit=document.createElement("button");edit.type="button";edit.textContent="✏️ Edit Account";
  edit.onclick=()=>{$("psnAccountEditId").value=a.id;$("psnEmail").value=a.email;$("psnRegion").value=a.region||"";$("psnOnlineId").value=a.onlineId||"";$("psnNotes").value=a.notes||"";for(const o of $("psnGames").options)o.selected=(a.gameIds||[]).includes(o.value);$("psnAccountSave").textContent="💾 Update Account";$("psnAccountForm").scrollIntoView({behavior:"smooth",block:"center"});};
  const del=document.createElement("button");del.type="button";del.className="psn-danger";del.textContent="🗑️ Delete Account";
  del.onclick=async()=>{if(jdr10AnySold(a)){jdrNotice("This account has a permanent buyer and cannot be deleted.");return;}if(psnRentals.some(r=>r.accountId===a.id&&r.status!=="returned")){jdrNotice("Return or reassign active renters first.");return;}if(!await jdrConfirm("Delete this PSN account? Rental history remains."))return;try{await deleteDoc(doc(db,"psnAccounts",a.id));await psnLoad();await Promise.all((a.gameIds||[]).map(gid=>jdrRefreshPublicSlotsForGame(gid)));}catch(e){jdrNotice(e.message);}};
  actions.append(edit,del);card.append(actions);box.append(card);
 }
 const rentalBox=$("rentalList");rentalBox.replaceChildren();
 const rentalQuery=$("rentalSearch").value.trim().toLowerCase();
 const rentals=psnRentals.filter(r=>{
  if(jdrRentalsMounted && (!jdrRentalScopeGameId || r.gameId!==jdrRentalScopeGameId))return false;
  const account=psnAccounts.find(a=>a.id===r.accountId);
  return [r.renterName,psnGameTitle(r.gameId),account?.email||"",r.slot,r.status].join(" ").toLowerCase().includes(rentalQuery);
 }).sort((a,b)=>(a.status==="returned")-(b.status==="returned") || (a.returnDate||"").localeCompare(b.returnDate||""));
 if(!rentals.length)psnLine(rentalBox,"p",jdrRentalsMounted?"No renters found for this game.":"No matching rental records.");
 for(const r of rentals){
  const account=psnAccounts.find(a=>a.id===r.accountId);
  const card=document.createElement("div");card.className="psn-entry";
  psnLine(card,"strong","👤 "+(r.renterName||"Unknown renter"));
  psnLine(card,"small","🎮 "+psnGameTitle(r.gameId)+" • "+psnSlotLabel(r.slot));
  psnLine(card,"small","📧 "+(account?.email||"Account unavailable"));
  psnLine(card,"small",(r.permanentSaleId?"👑 Converted to Permanent":r.status==="returned"?"🟢 Returned":jdr93Overdue(r)?"🔴 Overdue":"🔴 Currently Rented")+" • Start: "+jdr93Label(r.startDate,r.startAt)+" • Return: "+jdr93Label(r.returnDate,r.returnAt));
  const edit=document.createElement("button");edit.type="button";edit.textContent="✏️ Edit Renter";
  edit.onclick=()=>{ $("psnRentalEditId").value=r.id;jdrGameFirstPrefill(r.gameId,r.accountId);$("psnRentalSlot").value=r.slot;$("psnRenterName").value=r.renterName;$('jdr92RentalPhone').value=r.phoneNumber||'';$("psnStartDate").value=r.startDate||"";$("psnReturnDate").value=r.returnDate||"";jdr93Prefill(r);$("psnRentalStatus").value=r.status;$("psnRentalSave").textContent="💾 Update Assignment";$("psnRentalForm").scrollIntoView({behavior:"smooth",block:"center"});};
  if(r.permanentSaleId){psnLine(card,"small","Permanent sale ID: "+r.permanentSaleId+" • Original rental retained");}else card.append(edit);
  if(r.status==='rented'){
   psnLine(card,'small','Plan: '+(jdrSwapLabels[r.rentalPlan]||'Not configured')+' • Recorded swaps: '+(r.swapCount||0));
   const swap=document.createElement('button');swap.type='button';swap.textContent='🔄 Swap Game';swap.style.cssText='margin:8px;background:#12543d;border-color:#32a77b';swap.onclick=()=>jdrOpenSwap(r);card.append(swap);
   // V9.0.2: expose the existing verified return workflow on active rental cards.
   const returned=document.createElement('button');returned.type='button';returned.textContent='✅ Mark Returned';
   returned.style.cssText='margin:8px;background:#17633e;border-color:#32a77b';
   returned.onclick=async()=>{
    returned.disabled=true;
    try{
     if(!await jdrConfirm('Confirm return of '+(r.renterName||'this renter')+' / '+psnGameTitle(r.gameId)+'?\n\nVerify console sharing is disabled and account access is secured. Eligible rewards and any approved late penalty will be recorded once.'))return;
     if(!await jdrConfirmPsnReturn(r)){returned.disabled=false;return;}
     try{await psnLog('Returned',r,'Confirmed by admin from Rental Management');}
     catch(error){console.error('Return history log failed:',error);jdrNotice('Return saved, but activity history could not be logged: '+error.message);}
     await psnLoad();
    }catch(error){jdrNotice('Could not complete return: '+error.message);}
    finally{returned.disabled=false;}
   };
   card.append(returned);
  }
  rentalBox.append(card);
 }
 const history=$("psnRentalHistory");history.replaceChildren();
 if(!psnHistory.some(h=>!jdrRentalsMounted || (jdrRentalScopeGameId && h.gameId===jdrRentalScopeGameId)))psnLine(history,"p","No rental history for this game yet.");
 for(const h of psnHistory.filter(h=>!jdrRentalsMounted || (jdrRentalScopeGameId && h.gameId===jdrRentalScopeGameId)).slice(0,40)){const row=document.createElement("div");row.className="psn-entry";psnLine(row,"small",`${h.action||"Update"} • ${h.renterName||""} • ${h.gameName||""} • ${psnSlotLabel(h.slot)} • ${h.email||""}`);psnLine(row,"small",(h.createdAt?.toDate?.()?.toLocaleString("en-PH")||"Time pending")+(h.details?" • "+h.details:""));history.append(row);}
}
async function psnLog(action,r,details=""){
 await setDoc(doc(collection(db,"psnRentalHistory")),{action,accountId:r.accountId,gameId:r.gameId,gameName:psnGameTitle(r.gameId),slot:r.slot,renterName:r.renterName,email:psnAccounts.find(a=>a.id===r.accountId)?.email||"",details,createdAt:serverTimestamp()});
}
async function psnLoad(includeHistory=true){
 if(auth.currentUser?.uid!==ADMIN_UID)return;
 jdrFinderLoading++;jdrFinderRender();
 try{
  const [a,r,h]=await Promise.all([getDocs(collection(db,"psnAccounts")),getDocs(collection(db,"psnRentals")),includeHistory===false?Promise.resolve(null):getDocs(collection(db,"psnRentalHistory"))]);
  psnAccounts=a.docs.map(d=>({id:d.id,...d.data()})).sort((a,b)=>a.email.localeCompare(b.email));
  psnRentals=r.docs.map(d=>({id:d.id,...d.data()}));
  renderPsnExpiryAlerts();v4RenderCalendar();
  if(h)psnHistory=h.docs.map(d=>({id:d.id,...d.data()})).sort((a,b)=>(b.createdAt?.seconds||0)-(a.createdAt?.seconds||0));
  psnGameChoices();psnAccountChoices();psnRender();psnLibraryRender();
  if(jdrRentalsMounted)jdrGameRentalFilter();
 jdrFinderLoadedAt=new Date();jdrFinderFailed=false;
 }catch(e){jdrFinderFailed=true;psnMsg("psnAccountMessage","❌ Unable to load PSN records: "+e.message);}
 finally{jdrFinderLoading--;jdrFinderRender();}
}
$("openPsnPanel").onclick=()=>{openModal("psnManagementModal");psnLoad();};
$("openRentalPanel").onclick=()=>{if(jdrRentalsMounted)jdrSwitchManageTab('game');openModal("rentalManagementModal");psnLoad();};
$("closeRentalPanel").onclick=()=>closeModal("rentalManagementModal");
$("rentalSearch").oninput=psnRender;
$("rentalRefresh").onclick=psnLoad;
$("closePsnPanel").onclick=()=>closeModal("psnManagementModal");
$("psnAccountClear").onclick=psnClearAccount;
$("psnRentalClear").onclick=psnClearRental;
$("psnRentalGame").onchange=()=>{
 // Clear the old account when a different game is picked, even if it also owns that game.
 jdrGameFirstAccounts('');
 jdrGameFirstClearVoucherCheck();
};
$("psnRentalAccount").onchange=jdrGameFirstClearVoucherCheck;
$("psnRentalSlot").addEventListener('change',jdrGameFirstClearVoucherCheck);
$("psnSearch").oninput=psnRender;
$("psnSearchMode").onchange=()=>{
 const byGame=$("psnSearchMode").value==="game";
 $("psnSearch").value="";
 $("psnSearch").placeholder=byGame?"Type a game title (e.g. Phantom Blade Zero)":"Type a PSN email address";
 $("psnSearchHint").textContent=byGame?"Shows every PSN email that owns the matching game.":"Shows PSN accounts matching the email address.";
 psnRender();
};
$("psnRefresh").onclick=psnLoad;
$("psnAccountForm").onsubmit=async e=>{
 e.preventDefault();const btn=$("psnAccountSave");btn.disabled=true;
 try{
  if(auth.currentUser?.uid!==ADMIN_UID)throw Error("Admin only");
  const email=$("psnEmail").value.trim().toLowerCase();const id=$("psnAccountEditId").value;
  if(psnAccounts.some(a=>a.email.toLowerCase()===email&&a.id!==id))throw Error("Email already exists. Edit its existing record.");
  const sameEmail=await getDocsFromServer(query(collection(db,"psnAccounts"),where("email","==",email)));if(sameEmail.docs.some(d=>d.id!==id))throw Error("Email already exists on server. Edit the existing record.");
  const gameIds=[...$("psnGames").selectedOptions].map(o=>o.value);
  const previousGameIds=psnAccounts.find(a=>a.id===id)?.gameIds||[];
  const data={email,region:$("psnRegion").value.trim(),onlineId:$("psnOnlineId").value.trim(),notes:$("psnNotes").value.trim(),gameIds,updatedAt:serverTimestamp()};
  if(id){const locked=psnAccounts.find(a=>a.id===id);if(jdr10AnySold(locked)&&["email","region","onlineId","gameIds"].some(k=>JSON.stringify(locked[k]??(k==="gameIds"?[]:""))!==JSON.stringify(data[k])))throw Error("Permanent buyer protected. Only notes may be changed on this PSN account.");const active=psnRentals.filter(r=>r.accountId===id&&r.status==="rented");if(active.some(r=>!gameIds.includes(r.gameId)))throw Error("Cannot unlink a game with an active renter. Return/reassign first.");await updateDoc(doc(db,"psnAccounts",id),data);}
  else await setDoc(doc(collection(db,"psnAccounts")),{...data,createdAt:serverTimestamp()});
  psnClearAccount();await psnLoad();
  const affectedGames=[...new Set([...previousGameIds,...gameIds])];
  const syncResults=await Promise.allSettled(affectedGames.map(gid=>jdrRefreshPublicSlotsForGame(gid)));
  const syncFailed=syncResults.filter(r=>r.status==="rejected");
  psnMsg("psnAccountMessage",syncFailed.length?"⚠️ PSN account saved, but some public availability updates failed. Use Refresh Public Slots below.":"✅ PSN account saved. Customer availability refreshed.");
 }catch(err){psnMsg("psnAccountMessage","❌ "+err.message);}finally{btn.disabled=false;}
};
// PAID PSN EXTENSIONS — separate accounts, transactional finance, aggregate public availability.
let jdrPaidExtensionBusy=false;
function jdrAddPaidExtensionDate(iso,period){
 const [y,m,d]=iso.split('-').map(Number);
 const base=new Date(y,m-1,d,12);
 const [ty,tm,td]=todayISO().split('-').map(Number);
 const today=new Date(ty,tm-1,td,12);
 if(base<today)base.setTime(today.getTime());
 if(period==='month'){
  const day=base.getDate();base.setDate(1);base.setMonth(base.getMonth()+1);
  const last=new Date(base.getFullYear(),base.getMonth()+1,0).getDate();
  base.setDate(Math.min(day,last));
 }else base.setDate(base.getDate()+7);
 return [base.getFullYear(),String(base.getMonth()+1).padStart(2,'0'),String(base.getDate()).padStart(2,'0')].join('-');
}
// V10.0 permanent access: immutable, account-level slot locks.
function jdr10Sold(a,slot){return !!a?.permanentSlots?.[slot];}
function jdr10AnySold(a){return jdr10Sold(a,'trophy')||jdr10Sold(a,'nonTrophy');}
function jdr10CountKey(slot){return slot==='trophy'?'permanentSoldTrophy':'permanentSoldNonTrophy';}
function jdr10OutKey(slot){return slot==='trophy'?'permanentSoldOutTrophy':'permanentSoldOutNonTrophy';}
function jdr10HasSales(g){return Number(g?.permanentSoldTrophy||0)>0||Number(g?.permanentSoldNonTrophy||0)>0;}
function jdr10PublicFields(slot,pub){const f=slotFields(slot);return {[f.status]:pub.status,[f.date]:pub.date,[jdr10CountKey(slot)]:pub.soldCount,[jdr10OutKey(slot)]:pub.soldOut,inventoryRevision:serverTimestamp()};}
function jdr10OverallPatch(g,changes){if(!jdr10HasSales(g)&&!jdr10HasSales(changes))return changes;const next={...g,...changes};return {...changes,status:derivedGameStatus(getSlotStatus(next,'trophy'),getSlotStatus(next,'nonTrophy'),g.status)};}
function jdr10Free(a,slot,rentals){return !jdr10Sold(a,slot)&&!rentals.some(r=>r.accountId===a.id&&r.slot===slot&&r.status!=='returned');}
function jdrPublicSlotFromRentals(gameId,slot,accounts,rentals){
 const owners=accounts.filter(a=>(a.gameIds||[]).includes(gameId));
 if(!owners.length)return null;
 const soldCount=owners.filter(a=>jdr10Sold(a,slot)).length;
 const unsold=owners.filter(a=>!jdr10Sold(a,slot));
 const soldOut=unsold.length===0;
 if(soldOut)return {status:'currently-rented',date:'Permanent slots sold',soldCount,soldOut};
 if(unsold.some(a=>jdr10Free(a,slot,rentals)))return {status:'available',date:'Available Now',soldCount,soldOut};
 const active=rentals.filter(r=>unsold.some(a=>a.id===r.accountId)&&r.slot===slot&&r.status==='rented'&&/^\d{4}-\d{2}-\d{2}$/.test(r.returnDate||''));
 const day=active.map(r=>r.returnDate).sort()[0];
 const earliest=active.filter(r=>r.returnDate===day);
 const times=earliest.map(r=>{const ms=jdr109bExact(r.returnAt);return ms!==null&&jdr109bDay(ms)===day?ms:null;});
 // A legacy slot on the earliest day could return before a timed one; never invent its time.
 const date=!day?'Not available':times.every(ms=>ms!==null)?new Date(Math.min(...times)+8*3600000).toISOString().replace('Z','+08:00'):dateToText(day);
 return {status:'currently-rented',date,soldCount,soldOut};
}
$("psnExtendApply").onclick=async()=>{
 if(jdrPaidExtensionBusy)return;
 const btn=$("psnExtendApply"),message=$("psnExtendMessage");
 const rentalId=$("psnRentalEditId").value;
 const amount=Number($( "psnExtendAmount").value);
 const period=$("psnExtendPeriod").value;
 try{
  if(auth.currentUser?.uid!==ADMIN_UID)throw Error('Admin sign-in required.');
  if(!rentalId)throw Error('Select a saved renter assignment first.');
  if(!Number.isFinite(amount)||amount<=0||amount>100000000||Math.round(amount*100)!==amount*100)throw Error('Enter actual payment received, up to 2 decimal places.');
  const rental=psnRentals.find(r=>r.id===rentalId);
  if(!rental||rental.status!=='rented')throw Error('Only active saved rentals can be extended.');
  if(!/^\d{4}-\d{2}-\d{2}$/.test(rental.returnDate||''))throw Error('Saved return date is invalid.');
  if($("psnRentalAccount").value!==rental.accountId||$("psnRentalGame").value!==rental.gameId||$("psnRentalSlot").value!==rental.slot)throw Error('Save any account, game or slot edits before extending.');
  if(!gameCache.has(rental.gameId))throw Error('Game no longer exists. No payment recorded.');
  const currentReturn=rental.returnDate;
  const newReturn=jdrAddPaidExtensionDate(currentReturn,period);
  const newExact=jdr93Extend(rental,newReturn);
  const label=period==='month'?'1 Month':'1 Week';
  jdrPaidExtensionBusy=true;btn.disabled=true;message.textContent='⏳ Verifying records and confirming payment…';
  // Load ALL account/rental records; aggregate across independent PSN accounts.
  const [accountList,rentalList]=await Promise.all([getDocs(collection(db,'psnAccounts')),getDocs(collection(db,'psnRentals'))]);
  const accounts=accountList.docs.map(d=>({id:d.id,...d.data()}));
  const rentals=rentalList.docs.map(d=>({id:d.id,...d.data()}));
  if(!await jdr91Review(rental.renterName,rental.memberUid,rentals.filter(r=>r.id!==rentalId),rental.phoneNumber))return;
  if(!await jdrConfirm(`Confirm payment received?\n\nRenter: ${rental.renterName}\nGame: ${psnGameTitle(rental.gameId)}\nAccount: ${psnAccounts.find(a=>a.id===rental.accountId)?.email||'Unknown'}\nSlot: ${psnSlotLabel(rental.slot)}\nExtension: ${label}\nReturn: ${jdr93Label(currentReturn,rental.returnAt)} → ${jdr93Label(newReturn,newExact.returnAt)}\nPaid: ₱${amount.toFixed(2)}\n\nOther PSN renters will remain unchanged.`))return;
  const sameSlot=rentals.filter(r=>r.gameId===rental.gameId&&r.slot===rental.slot);
  const activeOnSameAccount=sameSlot.filter(r=>r.status==='rented'&&r.accountId===rental.accountId&&r.id!==rentalId);
  if(activeOnSameAccount.length)throw Error('This PSN account has conflicting active assignments for this game/slot. Resolve these first.');
  const financeId=`extension_${rentalId}_${currentReturn.replace(/-/g,'')}_${newReturn.replace(/-/g,'')}`;
  const rentalRef=doc(db,'psnRentals',rentalId),gameRef=doc(db,'games',rental.gameId),financeRef=doc(db,'adminFinanceTransactions',financeId);
  const otherRefs=sameSlot.filter(r=>r.id!==rentalId).map(r=>doc(db,'psnRentals',r.id));
  const accountRefs=accounts.filter(a=>(a.gameIds||[]).includes(rental.gameId)).map(a=>doc(db,'psnAccounts',a.id));
  const result=await runTransaction(db,async tx=>{
   // All reads first; Firestore retries automatically on concurrent changes.
   const [rSnap,gSnap,fSnap,...rest]=await Promise.all([tx.get(rentalRef),tx.get(gameRef),tx.get(financeRef),...otherRefs.map(ref=>tx.get(ref)),...accountRefs.map(ref=>tx.get(ref))]);
   if(!rSnap.exists()||!gSnap.exists())throw Error('Rental or game was removed. Nothing saved.');
   if(fSnap.exists())throw Error('This exact extension was already recorded. Refresh before extending again.');
   const fresh=rSnap.data();
   await jdr91MemberGuard(tx,fresh.memberUid);
   if(fresh.status!=='rented'||fresh.returnDate!==currentReturn||fresh.returnAt!==rental.returnAt||fresh.accountId!==rental.accountId||fresh.gameId!==rental.gameId||fresh.slot!==rental.slot)throw Error('Rental changed in another tab. Refresh and retry.');
   const otherSnaps=rest.slice(0,otherRefs.length);
   const ownerSnaps=rest.slice(otherRefs.length);
   const freshOthers=otherSnaps.filter(s=>s.exists()).map(s=>({id:s.id,...s.data()}));
   const freshOwners=ownerSnaps.filter(s=>s.exists()).map(s=>({id:s.id,...s.data()}));
   if(jdr10Sold(freshOwners.find(a=>a.id===fresh.accountId),fresh.slot))throw Error('This slot has a permanent sale lock.');
   if(freshOthers.some(r=>r.accountId===fresh.accountId&&r.status==='rented'))throw Error('Conflicting active renter on this PSN account.');
   const publicSlot=jdrPublicSlotFromRentals(fresh.gameId,fresh.slot,freshOwners,[...freshOthers,{id:rentalId,...fresh,returnDate:newReturn,...newExact}]);
   tx.update(rentalRef,{returnDate:newReturn,...newExact,updatedAt:serverTimestamp(),lastPaidExtensionId:financeId,...(Number.isFinite(fresh.estimatePaid)?{estimatePaid:fresh.estimatePaid+amount}:{})});
   if(fresh.memberUid)jdr85History(tx,fresh.memberUid,rentalId,{...fresh,returnDate:newReturn,...newExact,...(Number.isFinite(fresh.estimatePaid)?{estimatePaid:fresh.estimatePaid+amount}:{})});
   if(publicSlot){
    const fields=slotFields(fresh.slot);
    tx.update(gameRef,{...jdr10OverallPatch(gSnap.data(),jdr10PublicFields(fresh.slot,publicSlot)),updatedAt:serverTimestamp()});
   }
   tx.set(financeRef,{
    type:'income',date:todayISO(),amount,category:'Rental extension',
    description:`${fresh.renterName} — ${psnGameTitle(fresh.gameId)} — ${psnSlotLabel(fresh.slot)} — ${label} paid extension`,
    reference:financeId,rentalId,gameId:fresh.gameId,slot:fresh.slot,accountId:fresh.accountId,
    previousReturnDate:currentReturn,newReturnDate:newReturn,createdAt:serverTimestamp(),createdBy:auth.currentUser.uid
   });
   tx.set(doc(collection(db,'psnRentalHistory')),{action:'Paid Extension',accountId:fresh.accountId,gameId:fresh.gameId,
    gameName:psnGameTitle(fresh.gameId),slot:fresh.slot,renterName:fresh.renterName,
    email:freshOwners.find(a=>a.id===fresh.accountId)?.email||'',
    details:`${label}: ${currentReturn} → ${newReturn}; confirmed paid ₱${amount.toFixed(2)}; finance ref ${financeId}`,
    createdAt:serverTimestamp()});
   return publicSlot;
  });
  $("psnReturnDate").value=newReturn;$("psnExtendAmount").value='';
  await Promise.allSettled([psnLoad(),loadAdminGames(),v4LoadFinance()]);
  message.textContent=`✅ Paid ₱${amount.toFixed(2)} confirmed. Return: ${newReturn}. Calendar and Finances updated. ${result?'Public availability recalculated across PSN accounts.':'Public status unchanged (no verified PSN capacity).'} Other renters unchanged.`;
 }catch(err){message.textContent='❌ '+err.message;}
 finally{jdrPaidExtensionBusy=false;btn.disabled=false;}
};
// New rental payment and assignment are written atomically to prevent partial saves.
let jdrLastEditId=null;
function jdrToggleNewRentalPayment(){
 const editId=$("psnRentalEditId").value, fresh=!editId;
 const existing=psnRentals.find(r=>r.id===editId);
 if(jdrLastEditId!==editId){jdr93Prefill(existing);jdrLastEditId=editId;$('jdrSwapPlan').value=existing?.rentalPlan||(fresh?'weekly':'');$('jdrLegacyDates').value='';if(fresh)jdr93Calculate();}
 $('jdrSwapPlan').disabled=!!existing?.rentalPlan;
 $('jdrLegacyHistory').hidden=fresh||!!existing?.rentalPlan;
 if(fresh&&!$('psnStartDate').value)jdr93Prefill(null);
 $("jdrNewRentalPaymentBox").style.display=fresh?"grid":"none";
 $("jdrNewRentalHelp").style.display=fresh?"block":"none";
 if($("jdr110AdminBox"))$("jdr110AdminBox").hidden=!fresh;
 jdr111Refresh();
 jdr94Paint(existing,editId);
 $("psnRentalSave").textContent=fresh?"💳 Confirm Payment & Save Rental":"💾 Update Assignment";
}
$("psnRentalEditId").addEventListener("change",jdrToggleNewRentalPayment);
new MutationObserver(jdrToggleNewRentalPayment).observe($("psnRentalEditId"),{attributes:true,attributeFilter:["value"]});
// Existing edit buttons set input.value programmatically; observe click flow as well.
document.addEventListener("click",()=>setTimeout(jdrToggleNewRentalPayment,0));
jdrToggleNewRentalPayment();
let jdrNewRentalSaving=false;
$("psnRentalForm").onsubmit=async e=>{
 e.preventDefault();if(jdrNewRentalSaving)return;
 const btn=$("psnRentalSave");btn.disabled=true;jdrNewRentalSaving=true;
 try{
  if(auth.currentUser?.uid!==ADMIN_UID)throw Error("Admin only");
  const id=$("psnRentalEditId").value,accountId=$("psnRentalAccount").value,gameId=$("psnRentalGame").value,slot=$("psnRentalSlot").value;
  const renterName=$("psnRenterName").value.trim(),status=$("psnRentalStatus").value,returnDate=$("psnReturnDate").value,startDate=$("psnStartDate").value;
  if(!psnAccounts.find(a=>a.id===accountId)?.gameIds?.includes(gameId))throw Error("Select a game owned by this PSN account.");
  if(!gameCache.has(gameId))throw Error("Game no longer exists in Game Management.");
  if(status==='rented'&&jdr10Sold(psnAccounts.find(a=>a.id===accountId),slot))throw Error("This PSN slot is permanently sold.");
  if(!renterName||!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(returnDate))throw Error("Renter name and valid return date required.");
  if(startDate&&returnDate<startDate)throw Error("Return date must not be before start date.");
  if(status==="rented"&&psnRentals.some(r=>r.id!==id&&r.accountId===accountId&&r.gameId===gameId&&r.slot===slot&&r.status==="rented"))throw Error("This PSN account/game/slot already has an active renter.");
  const rawPhone=$('jdr92RentalPhone').value.trim(),phoneNumber=jdr92Phone(rawPhone);if((!id||rawPhone)&&!phoneNumber)throw Error('Enter a valid mobile number.');
  const data={accountId,gameId,slot,renterName,startDate,returnDate,status,updatedAt:serverTimestamp(),...(phoneNumber?{phoneNumber}:{})};
  Object.assign(data,jdr93Times(startDate,returnDate,!id));
  if(!id && $("jdr85Member").value) data.memberUid=$("jdr85Member").value;
  const old=psnRentals.find(r=>r.id===id);
  if(id){
   if(old?.permanentSaleId)throw Error("Converted rental is read-only.");
   if(status==='rented'&&phoneNumber&&phoneNumber!==old?.phoneNumber&&!await jdr91Review(renterName,old?.memberUid,psnRentals.filter(r=>r.id!==id),phoneNumber))return;
   if(old?.status!=="returned" && status==="returned")throw Error("Use Mark Returned to verify return proof and credit rewards.");
   if(old?.status==="returned" && status!=="returned")throw Error("Create a new rental instead of reopening a completed rental.");
   if(old?.status==='rented'&&(old.gameId!==gameId||old.accountId!==accountId||old.slot!==slot))throw Error('Use Swap Game for active assignment changes.');
   // Existing rental edits never create initial-payment income.
   if(!old?.rentalPlan && $('jdrSwapPlan').value){
    const plan=$('jdrSwapPlan').value, dates=$('jdrLegacyDates').value.trim()?$('jdrLegacyDates').value.split(',').map(x=>x.trim()):[];
    if(!jdrSwapLabels[plan]||dates.some(d=>!/^\d{4}-\d{2}-\d{2}$/.test(d)||!Number.isFinite(Date.parse(d))||new Date(d).toISOString().slice(0,10)!==d||d>todayISO()||d<startDate)||new Set(dates).size!==dates.length)throw Error('Check plan and prior swap dates.');
    await runTransaction(db,async tx=>{const ref=doc(db,'psnRentals',id),snap=await tx.get(ref);if(!snap.exists()||snap.data().rentalPlan||jdr90RentalFingerprint(snap.data())!==jdr90RentalFingerprint(old))throw Error('Rental changed. Refresh.');tx.update(ref,{...data,rentalPlan:plan,swapDates:dates,swapCount:dates.length});if(snap.data().memberUid)jdr85History(tx,snap.data().memberUid,id,{...snap.data(),...data});});
   }else await runTransaction(db,async tx=>{const ref=doc(db,"psnRentals",id),snap=await tx.get(ref);if(!snap.exists()||!old||jdr90RentalFingerprint(snap.data())!==jdr90RentalFingerprint(old))throw Error("Rental changed. Refresh.");tx.update(ref,data);if(snap.data().memberUid)jdr85History(tx,snap.data().memberUid,id,{...snap.data(),...data});});
   await jdrRefreshPublicSlotsForGame(gameId);
   if(old && (old.gameId!==gameId || old.slot!==slot))await jdrRefreshPublicSlotsForGame(old.gameId);
   try{await psnLog(status==="returned"?"Returned":"Assignment Updated",data,old?`Previous: ${old.status}, ${old.returnDate}`:"");}catch(err){console.error("PSN history:",err);}
   psnMsg("psnRentalMessage","✅ Assignment updated. No new payment added.");
  }else{
   const plan=$('jdrSwapPlan').value;
   if(!jdrSwapLabels[plan])throw Error('Select the rental plan.');
   Object.assign(data,{rentalPlan:plan,swapCount:0,swapDates:[],latePenaltyPolicy:"hourly10-v1"});
   if(status!=="rented")throw Error("New paid rental must be Currently Rented. Use edit to mark returned later.");
   jdr111Refresh();
   const priceSelection=jdr111SaveSelection();
   const amount=priceSelection.net/100;
   const voucherCode=$('jdr110AdminCode')?.value.trim()||'', voucherGross=Number($('jdr110AdminGross')?.value||0);
   if(voucherCode&&(!data.memberUid||!/^JDR-[A-Za-z0-9]{20}$/.test(voucherCode)||!$('jdr110AdminNoStack').checked||!Number.isFinite(voucherGross)||voucherGross<=amount||!Number.isSafeInteger(Math.round(voucherGross*100))))throw Error('Select the correct linked member, enter the voucher and original price, and verify payment/no stacking.');
   const deposit=jdr94Amount();
   const note=$("jdrNewRentalNote").value.trim();
   // Use a single transaction for rental, finance, history and aggregate public availability.
   const [aList,rList]=await Promise.all([getDocs(collection(db,'psnAccounts')),getDocs(collection(db,'psnRentals'))]);
   const accounts=aList.docs.map(d=>({id:d.id,...d.data()}));
   const rentals=rList.docs.map(d=>({id:d.id,...d.data()}));
   if(!await jdr91Review(renterName,data.memberUid,rentals,phoneNumber))return;
   if(!await jdrConfirm(`Confirm payment received and save NEW rental?\n\nRenter: ${renterName}\nMobile: ${phoneNumber}\nGame: ${psnGameTitle(gameId)}\nPSN: ${psnAccounts.find(a=>a.id===accountId)?.email||''}\nSlot: ${psnSlotLabel(slot)}\nReturn: ${jdr93Label(returnDate,data.returnAt)}\nRental fee: ₱${amount.toFixed(2)}${voucherCode?`\nReward voucher: ${voucherCode} · Original ₱${voucherGross.toFixed(2)} · Discount ₱${(voucherGross-amount).toFixed(2)}`:""}\nSecurity deposit: ₱${deposit.toFixed(2)}\nTotal received: ₱${(amount+deposit).toFixed(2)}\n\nThis will create ONE rental and ONE rental income entry. Deposit is recorded separately.`))return;
   const sameSlot=rentals.filter(r=>r.gameId===gameId&&r.slot===slot);
   const rentalRef=doc(collection(db,'psnRentals'));
   const financeRef=doc(db,'adminFinanceTransactions',`rental_${rentalRef.id}`);
   const gameRef=doc(db,'games',gameId);
   const otherRefs=sameSlot.map(r=>doc(db,'psnRentals',r.id));
   const ownerRefs=accounts.filter(a=>(a.gameIds||[]).includes(gameId)).map(a=>doc(db,'psnAccounts',a.id));
   await runTransaction(db,async tx=>{
    const [gameSnap,financeSnap,...rest]=await Promise.all([tx.get(gameRef),tx.get(financeRef),...otherRefs.map(r=>tx.get(r)),...ownerRefs.map(r=>tx.get(r))]);
    await jdr91MemberGuard(tx,data.memberUid);
    if(!gameSnap.exists())throw Error('Game was removed. No payment recorded.');
    if(!priceSelection.manual&&jdr111CatalogCents(gameSnap.data(),plan,slot)!==priceSelection.gross)throw Error('Game price changed. Nothing saved. Refresh Game Management and review the payment.');
    let voucherPatch={};
    if(voucherCode){
     const vr=doc(db,'memberRewardVouchers',data.memberUid),vs=await tx.get(vr),v=vs.data();
     if(!vs.exists()||v.uid!==data.memberUid||v.code!==voucherCode||v.status!=='active'||![100,200,400,800].includes(v.cost)||!v.createdAt?.toMillis)throw Error('Voucher invalid, unavailable or already used. Nothing saved.');
     const discount=v.cost/4;
     if(Math.round(voucherGross*100)!==Math.round(amount*100)+discount*100||amount+discount<=discount)throw Error('Voucher discount does not match actual payment. Nothing saved.');
     voucherPatch={rewardVoucherCode:v.code,rewardVoucherDiscount:discount,rewardVoucherOriginalPrice:amount+discount};
     // All reads above precede writes; consumption and rental creation commit together.
     tx.update(vr,{status:'used',usedAt:serverTimestamp(),updatedAt:serverTimestamp(),rentalId:rentalRef.id});
     tx.set(doc(db,'memberRewardVoucherHistory',data.memberUid,'records',v.code),{code:v.code,cost:v.cost,rentalId:rentalRef.id,gameName:psnGameTitle(gameId),usedAt:serverTimestamp()});
    }
    if(!gameSnap.exists())throw Error('Game was removed. No payment recorded.');
    if(financeSnap.exists())throw Error('This rental payment already exists.');
    const otherRentals=rest.slice(0,otherRefs.length).filter(x=>x.exists()).map(x=>({id:x.id,...x.data()}));
    const owners=rest.slice(otherRefs.length).filter(x=>x.exists()).map(x=>({id:x.id,...x.data()}));
    if(!owners.some(a=>a.id===accountId&&(a.gameIds||[]).includes(gameId)))throw Error('PSN account no longer owns this game.');
    if(jdr10Sold(owners.find(a=>a.id===accountId),slot))throw Error('Permanent slot sold. No payment or rental recorded.');
    if(otherRentals.some(r=>r.accountId===accountId&&r.status==='rented'))throw Error('This PSN account/game/slot already has an active renter. Nothing charged.');
    const publicSlot=jdrPublicSlotFromRentals(gameId,slot,owners,[...otherRentals,{...data,id:rentalRef.id}]);
    tx.set(rentalRef,{...data,...voucherPatch,createdAt:serverTimestamp(),initialPaymentId:financeRef.id,estimatePaid:amount,depositAmount:deposit,depositStatus:deposit>0?"held":"none",depositReceivedAt:deposit>0?serverTimestamp():null});
    if(data.memberUid)jdr85History(tx,data.memberUid,rentalRef.id,{...data,estimatePaid:amount});
    tx.set(financeRef,{...voucherPatch,type:'income',date:todayISO(),amount,category:'New rental',description:`${renterName} — ${psnGameTitle(gameId)} — ${psnSlotLabel(slot)}${note?' — '+note:''}`,reference:financeRef.id,rentalId:rentalRef.id,gameId,slot,accountId,createdAt:serverTimestamp(),createdBy:auth.currentUser.uid});
    tx.set(doc(collection(db,'psnRentalHistory')),{action:'New Rental + Payment',accountId,gameId,gameName:psnGameTitle(gameId),slot,renterName,details:`Return: ${returnDate}; confirmed paid ₱${amount.toFixed(2)}; finance ref ${financeRef.id}`,createdAt:serverTimestamp()});
    if(publicSlot){const fields=slotFields(slot);tx.update(gameRef,{...jdr10OverallPatch(gameSnap.data(),jdr10PublicFields(slot,publicSlot)),updatedAt:serverTimestamp()});}
   });
   $("v4FinanceMonth").value=todayISO().slice(0,7);
   await Promise.allSettled([v4LoadFinance(),loadAdminGames()]);
   psnMsg("psnRentalMessage",`✅ Rental fee ₱${amount.toFixed(2)} and deposit ₱${deposit.toFixed(2)} saved. Deposit excluded from rental income.`);
  }
  $("jdr85Member").value="";psnClearRental();await psnLoad();jdrToggleNewRentalPayment();
 }catch(err){psnMsg("psnRentalMessage","❌ "+err.message);}finally{jdrNewRentalSaving=false;btn.disabled=false;jdrToggleNewRentalPayment();}
};
// V10.12.2 — Safe availability reconciliation. Retry once with fresh server snapshots on revision conflict.
function jdrAvailabilityConflict(gameId){
 const err=new Error('Inventory changed for '+gameId+'; retry refresh.');err.code='jdr/inventory-changed';return err;
}
async function jdrAvailabilityRetry(work){
 for(let attempt=0;attempt<2;attempt++){
  try{return await work();}
  catch(err){if(err?.code!=='jdr/inventory-changed'||attempt===1)throw err;console.warn('Availability inventory revision conflict; reloading server inventory once.');}
 }
}
async function jdrAvailabilityInventory(){
 const [as,rs]=await Promise.all([getDocsFromServer(collection(db,'psnAccounts')),getDocsFromServer(collection(db,'psnRentals'))]);
 return {accounts:as.docs.map(d=>({id:d.id,...d.data()})),rentals:rs.docs.map(d=>({id:d.id,...d.data()}))};
}
function jdrAvailabilityPatch(gameDoc,accounts,rentals){
 const changes={};
 for(const slot of ['trophy','nonTrophy']){const pub=jdrPublicSlotFromRentals(gameDoc.id,slot,accounts,rentals);if(pub)Object.assign(changes,jdr10PublicFields(slot,pub));}
 return Object.keys(changes).length?jdr10OverallPatch(gameDoc.data(),changes):null;
}
// V6.7 — Admin-only one-tap reconciliation for existing PSN account inventory.
(function(){
 const mount=document.getElementById("psnAccountForm");if(!mount)return;
 const button=document.createElement("button");button.type="button";
 button.textContent="🔄 Refresh Customer Slot Availability";
 button.style.cssText="display:block;width:100%;margin:12px 0;padding:14px;border:1px solid #59baff;border-radius:12px;background:#0d3b71;color:#fff;font-weight:800";
 mount.after(button);
 button.addEventListener("click",async()=>{
  if(auth.currentUser?.uid!==ADMIN_UID)return;
  button.disabled=true;button.textContent="⏳ Syncing all games...";
  try{
   const count=await jdrAvailabilityRetry(async()=>{
    const gSnap=await getDocsFromServer(collection(db,'games'));
    const {accounts,rentals}=await jdrAvailabilityInventory();
    const changesByGame=[];
    for(const gameDoc of gSnap.docs){const changes=jdrAvailabilityPatch(gameDoc,accounts,rentals);if(changes)changesByGame.push({gameDoc,changes});}
    if(changesByGame.length)await runTransaction(db,async tx=>{
     const current=await Promise.all(changesByGame.map(x=>tx.get(x.gameDoc.ref)));
     for(let i=0;i<current.length;i++){const baseline=changesByGame[i].gameDoc;if(!current[i].exists()||jdr10Revision(current[i].data())!==jdr10Revision(baseline.data()))throw jdrAvailabilityConflict(baseline.id);}
     for(const x of changesByGame)tx.update(x.gameDoc.ref,{...x.changes,updatedAt:serverTimestamp()});
    });
    return changesByGame.length;
   });
   await loadAdminGames();
   button.textContent=`✅ ${count} game(s) synced to customer website`;
  }catch(e){console.error(e);button.textContent="❌ Sync failed — tap to retry";jdrNotice("Public availability sync failed: "+e.message);}
  finally{button.disabled=false;}
 });
})();
// A rental is never released by date alone; only status="returned" releases it.
async function jdrRefreshPublicSlotsForGame(gameId){
 if(auth.currentUser?.uid!==ADMIN_UID||!gameId)return;
 const gr=doc(db,'games',gameId);
 await jdrAvailabilityRetry(async()=>{
  const baseline=await getDocFromServer(gr);if(!baseline.exists())return;
  const {accounts,rentals}=await jdrAvailabilityInventory();
  const changes=jdrAvailabilityPatch(baseline,accounts,rentals);
  if(!changes)return;
  await runTransaction(db,async tx=>{
   const g=await tx.get(gr);if(!g.exists()||jdr10Revision(g.data())!==jdr10Revision(baseline.data()))throw jdrAvailabilityConflict(gameId);
   tx.update(gr,{...changes,updatedAt:serverTimestamp()});
  });
 });
 await loadAdminGames();
}

async function jdrConfirmPsnReturn(rental){
 const rr=doc(db,"psnRentals",rental.id);
 const current=await getDoc(rr);if(!current.exists()||jdr90RentalFingerprint(current.data())!==jdr90RentalFingerprint(rental))throw Error("Rental changed since display. Refresh before confirming return.");
 const decision=await jdr120ReturnReview(current.data());
 if(!decision)return false;
 const result=await jdr85Complete(rental.id,true,undefined,jdr90RentalFingerprint(rental),decision);
 if(result)jdrNotice(result);
 try{await jdrRefreshPublicSlotsForGame(rental.gameId);}
 catch(err){console.error("Public availability sync failed:",err);jdrNotice("Return saved, but customer availability could not be refreshed. Please refresh and check Game Management: "+err.message);}
 return true;
}
// Reconcile admin game slot updates with existing renter assignments.
// Does NOT invent renter identities or mark public slots rented from waiting-list requests.
let psnSyncBusy=false;
async function psnSyncFromGames(){
 // Public game availability is an aggregate of PSN accounts, not a return confirmation.
 // Never auto-return individual renters when one public slot becomes available.
 return;
}

/* PSN RENTAL ALERTS: admin dashboard only; no background push */
function renderPsnExpiryAlerts(){
 const box=$("psnExpiryList"),count=$("psnAlertCount");if(!box)return;
 box.replaceChildren();const today=new Date();today.setHours(0,0,0,0);
 const items=psnRentals.filter(r=>r.status==="rented"&&/^\d{4}-\d{2}-\d{2}$/.test(r.returnDate||""))
  .map(r=>{const [y,m,d]=r.returnDate.split("-").map(Number);const target=new Date(y,m-1,d);return {r,days:Math.round((target-today)/86400000)};})
  .filter(x=>x.days<=3).sort((a,b)=>a.days-b.days);
 count.textContent=items.length?`(${items.length})`:"(0)";
 if(!items.length){box.textContent="🟢 No PSN rentals expiring within the next 3 days.";return;}
 for(const {r,days} of items){
  const row=document.createElement("div");row.className="psn-alert-row";
  const title=document.createElement("strong");title.textContent=(days<0?"🚨 OVERDUE "+Math.abs(days)+" day(s)":days===0?"🔴 RETURN TODAY":days===1?"🟠 RETURN TOMORROW":"🟡 EXPIRING IN "+days+" DAYS")+" — "+(gameCache.has(r.gameId)?psnGameTitle(r.gameId):(r.gameName||"Game not linked"));
  const info=document.createElement("small");info.textContent=`👤 ${r.renterName} • ${psnSlotLabel(r.slot)} • 📧 ${psnAccounts.find(a=>a.id===r.accountId)?.email||"Unknown account"} • 📅 ${r.returnDate}`;
  const edit=document.createElement("button");edit.type="button";edit.textContent="✏️ Edit / Extend";
  edit.onclick=()=>{openModal("rentalManagementModal");$("psnRentalEditId").value=r.id;jdrGameFirstPrefill(r.gameId,r.accountId);$("psnRentalSlot").value=r.slot;$("psnRenterName").value=r.renterName;$('jdr92RentalPhone').value=r.phoneNumber||'';$("psnStartDate").value=r.startDate||"";$("psnReturnDate").value=r.returnDate||"";jdr93Prefill(r);$("psnRentalStatus").value=r.status;$("psnRentalSave").textContent="💾 Update Assignment";$("psnRentalForm").scrollIntoView({behavior:"smooth"});};
  const returned=document.createElement("button");returned.type="button";returned.textContent="✅ Mark Returned";
  returned.onclick=async()=>{if(!await jdrConfirm("Confirm that the PSN account was actually returned and disabled by "+r.renterName+"?"))return;returned.disabled=true;try{if(!await jdrConfirmPsnReturn(r)){returned.disabled=false;return;}await psnLog("Returned",r,"Confirmed by admin from PSN Rental Alert Center");await psnLoad();}catch(err){jdrNotice("Could not mark returned: "+err.message);returned.disabled=false;}};
  row.append(title,info,edit,returned);box.append(row);
 }
}

/* V4 - admin-only financial ledger and PSN calendar */
const v4Money=n=>"₱"+Number(n||0).toLocaleString("en-PH",{minimumFractionDigits:0,maximumFractionDigits:2});
let v4Transactions=[],v4CalendarMonth=new Date();
function v4MonthISO(d){return d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0");}
function v4RenderFinance(){
 const month=$("v4FinanceMonth").value;
 const entries=v4Transactions.filter(x=>(x.date||"").startsWith(month)).sort((a,b)=>(b.date||"").localeCompare(a.date||""));
 const revenue=entries.filter(x=>x.type==="income").reduce((sum,x)=>sum+Number(x.amount||0),0);
 const expenses=entries.filter(x=>x.type==="expense").reduce((sum,x)=>sum+Number(x.amount||0),0);
 $("v4Revenue").textContent=v4Money(revenue);$("v4Expenses").textContent=v4Money(expenses);
 $("v4Profit").textContent=v4Money(revenue-expenses);$("v4TxnCount").textContent=String(entries.length);
 const recoverySummary=$('jdr102FinanceSummary');if(recoverySummary){const gross=entries.filter(t=>t.category==='Permanent sale'&&t.type==='income').reduce((n,t)=>n+Number(t.amount||0),0),refunds=entries.filter(t=>t.category==='Permanent refund'&&t.type==='expense').reduce((n,t)=>n+Number(t.amount||0),0);recoverySummary.textContent='Permanent sales '+v4Money(gross)+' • Refunds '+v4Money(refunds)+' • Net '+v4Money(gross-refunds); }
 const host=$("v4FinanceList");host.replaceChildren();
 if(!entries.length){psnLine(host,"p","No confirmed transactions recorded for this month.");return;}
 for(const t of entries){
  const row=document.createElement("div");row.className="v4-record";
  const left=document.createElement("div");
  psnLine(left,"strong",(t.type==="income"?"🟢 +":"🔴 −")+v4Money(t.amount)+" • "+(t.description||""));
  psnLine(left,"small",(t.date||"")+" • "+(t.category||"Other")+(t.reference?" • Ref: "+t.reference:""));
  const del=document.createElement("button");del.type="button";del.textContent="Delete";
  del.onclick=async()=>{
   if(!await jdrConfirm("Delete this financial transaction? This cannot be undone."))return;
   del.disabled=true;
   try{await deleteDoc(doc(db,"adminFinanceTransactions",t.id));await v4LoadFinance();}
   catch(e){$("v4FinanceStatus").textContent="❌ Delete failed: "+e.message;del.disabled=false;}
  };
  if(["Permanent sale","Permanent refund"].includes(t.category))row.append(left);else row.append(left,del);host.append(row);
 }
}
async function v4LoadFinance(){
 if(auth.currentUser?.uid!==ADMIN_UID)return;
 try{
  const snap=await getDocs(collection(db,"adminFinanceTransactions"));
  v4Transactions=snap.docs.map(d=>({id:d.id,...d.data()}));
  v4RenderFinance();$("v4FinanceStatus").textContent="✅ Financial records loaded.";
 }catch(e){$("v4FinanceStatus").textContent="❌ Could not load financial records: "+e.message+" (check Firestore admin rules).";}
}
$("v4FinanceForm").addEventListener("submit",async e=>{
 e.preventDefault();
 const btn=$("v4FinanceSave");btn.disabled=true;
 try{
  if(auth.currentUser?.uid!==ADMIN_UID)throw Error("Admin access required.");
  const amount=Number($("v4TxnAmount").value);
  if(!Number.isFinite(amount)||amount<=0||amount>100000000)throw Error("Enter a valid amount.");
  const date=$("v4TxnDate").value,description=$("v4TxnDescription").value.trim();
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!description)throw Error("Date and description required.");
  await setDoc(doc(collection(db,"adminFinanceTransactions")),{
   type:$("v4TxnType").value,date,amount,category:$("v4TxnCategory").value,
   description,reference:$("v4TxnReference").value.trim(),createdAt:serverTimestamp(),
   createdBy:auth.currentUser.uid
  });
  $("v4FinanceForm").reset();$("v4TxnDate").value=todayISO();
  $("v4FinanceMonth").value=date.slice(0,7);
  await v4LoadFinance();$("v4FinanceStatus").textContent="✅ Payment / expense saved.";
 }catch(err){$("v4FinanceStatus").textContent="❌ "+err.message;}
 finally{btn.disabled=false;}
});
$("v4FinanceRefresh").onclick=v4LoadFinance;
$("v4FinanceMonth").onchange=v4RenderFinance;
function v42ShowRental(r){
 const modal=$("v42RentalModal"),host=$("v42RentalContent");
 host.replaceChildren();
 const g=gameCache.get(r.gameId);
 const account=psnAccounts.find(a=>a.id===r.accountId);
 const name=g?gameName(g):(r.gameName||"Game not linked");
 const today=todayISO();
 const status=jdr93Overdue(r)?"🚨 OVERDUE":r.returnDate===today?"🔴 DUE TODAY":"🟡 UPCOMING";
 const fields=[
  ["Status",status],["Game",name],["Renter",r.renterName||"Not recorded"],
  ["Slot",psnSlotLabel(r.slot)],["PSN email",account?.email||"Account not linked"],
  ["Start date",r.startDate||"Not recorded"],["Expected return",r.returnDate||"Not recorded"]
 ];
 for(const [label,value] of fields){
  const row=document.createElement("div");row.className="v42-field";
  psnLine(row,"small",label);psnLine(row,"strong",value);host.append(row);
 }
 const actions=document.createElement("div");actions.className="v43-actions";
 const edit=document.createElement("button");edit.type="button";edit.textContent="✏️ Edit / Extend";
 edit.onclick=()=>{
  modal.hidden=true;
  if(jdrRentalsMounted)jdrSwitchManageTab("game");
  openModal("rentalManagementModal");
  $("psnRentalEditId").value=r.id;
  jdrGameFirstPrefill(r.gameId,r.accountId);
  $("psnRentalSlot").value=r.slot;
  $("psnRenterName").value=r.renterName||"";$('jdr92RentalPhone').value=r.phoneNumber||'';
  $("psnStartDate").value=r.startDate||"";
  $("psnReturnDate").value=r.returnDate||"";jdr93Prefill(r);
  $("psnRentalStatus").value=r.status;
  $("psnRentalSave").textContent="💾 Update Assignment";
  $("psnRentalForm").scrollIntoView({behavior:"smooth",block:"center"});
 };
 const returned=document.createElement("button");returned.type="button";returned.textContent="✅ Mark Returned";
 returned.onclick=async()=>{
  if(!await jdrConfirm("Confirm that "+(r.renterName||"this renter")+" has returned the PSN account and disabled console sharing? This will mark this rental as returned."))return;
  returned.disabled=true;edit.disabled=true;
  try{
   if(!await jdrConfirmPsnReturn(r)){returned.disabled=false;edit.disabled=false;return;}
   await psnLog("Returned",r,"Confirmed by admin from Rental Calendar");
   modal.hidden=true;
   await psnLoad();
  }catch(err){jdrNotice("Could not complete return: "+err.message);returned.disabled=false;edit.disabled=false;}
 };
 actions.append(edit,returned);host.append(actions);
 modal.hidden=false;
 $("v42CloseRental").focus();
}
$("v42CloseRental").onclick=()=>{$("v42RentalModal").hidden=true;};
$("v42RentalModal").onclick=e=>{if(e.target===$("v42RentalModal"))$("v42RentalModal").hidden=true;};
document.addEventListener("keydown",e=>{if(e.key==="Escape")$("v42RentalModal").hidden=true;});
function v4RenderCalendar(){
 const grid=$("v4CalendarGrid");grid.replaceChildren();
 const y=v4CalendarMonth.getFullYear(),m=v4CalendarMonth.getMonth();
 $("v4MonthLabel").textContent=v4CalendarMonth.toLocaleDateString("en-PH",{month:"long",year:"numeric"});
 for(const day of ["Sun","Mon","Tue","Wed","Thu","Fri","Sat"])psnLine(grid,"strong",day);
 const first=new Date(y,m,1).getDay(),last=new Date(y,m+1,0).getDate();
 for(let i=0;i<first;i++){const blank=document.createElement("div");blank.className="v4-day empty";grid.append(blank);}
 const today=todayISO();
 let total=0,unmatched=0;
 for(let d=1;d<=last;d++){
  const iso=y+"-"+String(m+1).padStart(2,"0")+"-"+String(d).padStart(2,"0");
  const tile=document.createElement("div");tile.className="v4-day"+(iso===today?" today":"");
  psnLine(tile,"b",String(d));
  const returns=psnRentals.filter(r=>r.status==="rented"&&r.returnDate===iso);
  for(const r of returns){
   total++;
   const g=gameCache.get(r.gameId);
   const name=g?gameName(g):(r.gameName||"Game not linked");
   if(!g)unmatched++;
   const a=psnAccounts.find(a=>a.id===r.accountId);
   const status=iso<today?"🚨 OVERDUE":iso===today?"🔴 DUE TODAY":"🟡 UPCOMING";
   const item=document.createElement("div");item.className="v41-return";
   item.classList.add("v42-clickable");
   item.setAttribute("role","button");item.tabIndex=0;
   psnLine(item,"strong",status);
   psnLine(item,"span","🎮 "+name);
   psnLine(item,"span","👤 "+(r.renterName||"Renter not recorded"));
   item.title="Click for rental details";
   item.onclick=()=>v42ShowRental(r);
   item.onkeydown=e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();v42ShowRental(r);}};
   tile.append(item);
  }
  grid.append(tile);
 }
 $("v4CalendarNote").textContent="Shows "+total+" active PSN rental return(s) this month."+(unmatched?" "+unmatched+" record(s) reference a game not found in Game Management; check the linked game IDs.":"")+" Calendar is an admin reminder; a slot stays rented until return is confirmed.";
}
$("v4PrevMonth").onclick=()=>{v4CalendarMonth=new Date(v4CalendarMonth.getFullYear(),v4CalendarMonth.getMonth()-1,1);v4RenderCalendar();};
$("v4NextMonth").onclick=()=>{v4CalendarMonth=new Date(v4CalendarMonth.getFullYear(),v4CalendarMonth.getMonth()+1,1);v4RenderCalendar();};
$("v4RefreshCalendar").onclick=async()=>{await psnLoad();v4RenderCalendar();};
for(const btn of document.querySelectorAll("[data-v4-target]"))btn.onclick=()=>{
 const id=btn.dataset.v4Target;
 document.getElementById(id)?.scrollIntoView({behavior:"smooth",block:"start"});
 if(id==="v4Finance")v4LoadFinance();
 if(id==="v4Calendar")v4RenderCalendar();
};
function v4FilterGames(){
 const q=$("v4GameSearch").value.trim().toLowerCase(),status=$("v4GameFilter").value;
 let shown=0;
 for(const card of $("gameGrid").children){
  const text=card.textContent.toLowerCase();
  const heading=card.querySelector("h3")?.textContent.toLowerCase()||"";
  const statusLabel=card.querySelector(".status")?.textContent.toLowerCase()||"";
  const ok=heading.includes(q)&&(status==="all"||statusLabel.includes(status));
  card.style.display=ok?"":"none";if(ok)shown++;
 }
 $("v4GameCount").textContent=shown+" game(s)";
}
$("v4GameSearch").oninput=v4FilterGames;
$("v4GameFilter").onchange=v4FilterGames;
new MutationObserver(v4FilterGames).observe($("gameGrid"),{childList:true});
$("v4FinanceMonth").value=v4MonthISO(new Date());
$("v4TxnDate").value=todayISO();


/* WEBSITE VISITOR ANALYTICS — ADMIN READ ONLY; V6.9 bounded, on demand */
let jdrAnalyticsInFlight=null;
function jdrLoadVisitorAnalytics(){
 if(jdrAnalyticsInFlight)return jdrAnalyticsInFlight;
 jdrAnalyticsInFlight=jdrLoadVisitorAnalyticsCore().finally(()=>{jdrAnalyticsInFlight=null;});
 return jdrAnalyticsInFlight;
}
/* V9.0.6 Smart Analytics: local filters, no additional Firestore reads. */
const jdrRankData={views:null,interest:null,names:new Map(),period:'recent'};
function jdrRankRender(){
 const fmt=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila',year:'numeric',month:'2-digit',day:'2-digit'});
 const now=new Date(),today=fmt.format(now),week=fmt.format(new Date(now.getTime()-6*86400000));
 for(const [kind,id,unit] of [['interest','jdrTopInterest','click'],['views','jdrTopViewed','view']]){
  const el=document.getElementById(id),data=jdrRankData[kind];if(!el)continue;
  el.replaceChildren();
  const controls=document.createElement('div');controls.style.cssText='display:grid!important;grid-template-columns:repeat(auto-fit,minmax(min(100%,120px),1fr));gap:6px;margin:8px 0';
  for(const [value,label] of [['today','Today'],['week','Last 7 Days'],['month','This Month'],['recent','Recent Records']]){
   const b=document.createElement('button');b.type='button';b.className='manage';b.textContent=label;b.setAttribute('aria-pressed',String(value===jdrRankData.period));b.style.cssText='width:100%!important;min-width:0!important;margin:0!important;padding:9px 5px!important;font-size:12px!important;line-height:1.3!important;border:1px solid #365a84!important;background:'+(value===jdrRankData.period?'#175ac2':'#142b48')+'!important;color:#fff!important';b.onclick=()=>{jdrRankData.period=value;jdrRankRender()};controls.append(b);
  }el.append(controls);
  const note=document.createElement('small');note.style.cssText='display:block;margin:8px 0;color:#a8bddc';note.textContent='PH time · Up to 500 recent source records; filtered counts may be incomplete.';el.append(note);
  if(!data){el.append(document.createTextNode('Analytics unavailable or loading.'));continue;}
  const counts=new Map();let unidentified=0;for(const r of data){const d=r.createdAt?.toDate?.();const key=d?fmt.format(d):'';const p=jdrRankData.period;if(p!=='recent'&&(!key||key>today||(p==='today'&&key!==today)||(p==='week'&&key<week)||(p==='month'&&key.slice(0,7)!==today.slice(0,7))))continue;if(!r.gameId){unidentified++;continue;}counts.set(r.gameId,(counts.get(r.gameId)||0)+1);}
  const rank=[...counts].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0])).slice(0,5);if(!rank.length)el.append(document.createTextNode('No game-specific records in this period.'));if(unidentified){const missing=document.createElement('small');missing.style.cssText='display:block;margin:8px 0;color:#a8bddc';missing.textContent=unidentified+' '+unit+'(s) without a game ID — included in overall totals, not in game rankings.';el.append(missing);}
  rank.forEach(([id,n],i)=>{const row=document.createElement('div');row.className='business-row';const title=document.createElement('strong');title.textContent=(i+1)+'. '+(jdrRankData.names.get(id)||id.replace(/-/g,' ').replace(/\b\w/g,c=>c.toUpperCase()));const count=document.createElement('small');count.textContent=n.toLocaleString()+' '+unit+'(s)';const track=document.createElement('div');track.style.cssText='height:7px;background:#243956;border-radius:8px;margin-top:8px;overflow:hidden';const bar=document.createElement('div');bar.style.cssText='height:100%;background:#168cff;border-radius:8px;width:'+(100*n/rank[0][1])+'%';track.append(bar);row.append(title,count,track);el.append(row);});
 }
}
async function jdrLoadVisitorAnalyticsCore(){
 const status=document.getElementById("jdrVisitorStatus");
 if(auth.currentUser?.uid!==ADMIN_UID){status.textContent="Admin sign-in required.";return;}
 status.textContent="Loading visitor statistics…";
 jdrRankData.views=null;jdrRankData.interest=null;jdrRankData.names=new Map();jdrRankRender();
 try{
  const snapshot=await getDocs(query(collection(db,"websiteVisits"),orderBy("createdAt","desc"),limit(500)));
  const phFmt=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Manila",year:"numeric",month:"2-digit",day:"2-digit"});
  const phKey=date=>phFmt.format(date);
  const phToday=phKey(new Date());
  const currentMonth=phToday.slice(0,7);
  const unique=new Set(), dayCounts=new Map();
  let today=0,monthly=0,total=0;
  snapshot.forEach(item=>{
   const data=item.data();total++;
   if(typeof data.visitorId==="string"&&data.visitorId)unique.add(data.visitorId);
   const date=data.createdAt?.toDate?.();if(!date)return;
   const key=phKey(date);
   dayCounts.set(key,(dayCounts.get(key)||0)+1);
   if(key===phToday)today++;
   if(key.slice(0,7)===currentMonth)monthly++;
  });
  const metric=(id,n)=>document.getElementById(id).textContent=n.toLocaleString();
  metric("jdrTotalVisits",total);metric("jdrTodayVisits",today);
  metric("jdrUniqueVisitors",unique.size);metric("jdrMonthlyVisits",monthly);
  const chart=document.getElementById("jdrWeekChart");
  chart.replaceChildren();
  const days=[];
  for(let offset=6;offset>=0;offset--){
   const d=new Date(Date.now()-offset*86400000);
   const key=phKey(d);days.push({key,count:dayCounts.get(key)||0});
  }
  const max=Math.max(1,...days.map(x=>x.count));
  days.forEach(({key,count})=>{
   const col=document.createElement("div");
   col.style.cssText="display:flex;flex-direction:column;align-items:center;justify-content:flex-end;gap:5px;min-width:0";
   const number=document.createElement("span");number.textContent=count;
   number.style.cssText="font-size:12px;color:#cde5ff";
   const bar=document.createElement("div");
   bar.style.cssText="width:75%;max-width:45px;border-radius:6px 6px 0 0;background:#168cff;min-height:4px";
   bar.style.height=Math.max(4,Math.round(count/max*95))+"px";
   const label=document.createElement("span");label.textContent=key.slice(5);
   label.style.cssText="font-size:10px;color:#a8bddc;white-space:nowrap";
   col.append(number,bar,label);chart.append(col);
  });
  // Read-only V2 metrics. If one collection is restricted, existing visit metrics still work.
  const top=document.getElementById("jdrTopViewed");
  const setText=(id,value)=>{document.getElementById(id).textContent=value;};
  const results=await Promise.allSettled([
    getDocs(query(collection(db,"visitorPresence"),where("lastSeen",">=",new Date(Date.now()-120000)))),
    getDocs(query(collection(db,"gameDetailViews"),orderBy("createdAt","desc"),limit(500))),
    getDocs(collection(db,"games"))
  ]);
  const presenceResult=results[0],viewsResult=results[1],gamesResult=results[2];
  const warnings=[];
  if(presenceResult.status==="fulfilled"){
    const active=new Set(),cutoff=Date.now()-120000;
    presenceResult.value.forEach(item=>{
      const d=item.data(),t=d.lastSeen?.toMillis?.();
      if(t&&t>=cutoff)active.add(d.sessionId||item.id);
    });
    setText("jdrOnlineNow",active.size.toLocaleString());
  }else{setText("jdrOnlineNow","—");warnings.push("presence: "+(presenceResult.reason?.code||"read error"));}
  if(viewsResult.status==="fulfilled"){
    const counts=new Map();let totalViews=0;
    viewsResult.value.forEach(item=>{
      totalViews++;
      const id=item.data().gameId;
      if(typeof id==="string"&&id.trim())counts.set(id,(counts.get(id)||0)+1);
    });
    setText("jdrGameViews",totalViews.toLocaleString());
    setText("jdrGamesViewed",counts.size.toLocaleString());
    if(gamesResult.status==="fulfilled")gamesResult.value.forEach(item=>{const d=item.data();jdrRankData.names.set(item.id,d.title||d.name||item.id);});
    jdrRankData.views=viewsResult.value.docs.map(item=>item.data());
    jdrRankRender();
  }else{
    setText("jdrGameViews","—");setText("jdrGamesViewed","—");
    top.textContent="Cannot load game detail views.";
    warnings.push("game views: "+(viewsResult.reason?.code||"read error"));
  }
  status.textContent=(snapshot.size>=500?"⚠️ Low-read mode: showing up to 500 recent records per analytics collection, not lifetime totals. ":"Low-read mode active: analytics use up to 500 recent records per collection; not guaranteed lifetime totals. ")+(warnings.length?"Some analytics could not load ("+warnings.join("; ")+").":"Analytics loaded. Dates use Philippine time.");
  await jdrLoadV6Analytics();
 }catch(error){
  console.error("Visitor analytics:",error);
  status.textContent="Unable to read websiteVisits: "+(error.code||error.message||"Unknown error");
 }
}
document.getElementById("jdrRefreshVisitors").addEventListener("click",jdrLoadVisitorAnalytics);

/* V6 INTEREST DASHBOARD — READ ONLY */
async function jdrLoadV6Analytics(){
 const status=document.getElementById('jdrVisitorStatus');
 const put=(id,v)=>{const el=document.getElementById(id);if(el)el.textContent=v};
 const ids=['jdrMobileSessions','jdrDesktopSessions','jdrRentClicks','jdrWaitingClicks','jdrClicksToday','jdrClicksMonth'];
 try{
  const snap=await getDocs(query(collection(db,'visitorAnalyticsEvents'),orderBy("createdAt","desc"),limit(500)));
  const phKey=d=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila',year:'numeric',month:'2-digit',day:'2-digit'}).format(d);
  const today=phKey(new Date()),month=today.slice(0,7);
  const mobile=new Set(),desktop=new Set(),counts=new Map();let rent=0,waiting=0,day=0,monthly=0;
  snap.forEach(row=>{const d=row.data(),t=d.type,sid=d.sessionId||row.id;
   if(t==='device_mobile')mobile.add(sid);if(t==='device_desktop')desktop.add(sid);
   if(t!=='rent_click'&&t!=='waiting_click')return;
   if(t==='rent_click')rent++;else waiting++;
   if(d.gameId)counts.set(d.gameId,(counts.get(d.gameId)||0)+1);
   const when=d.createdAt?.toDate?.();if(when){const key=phKey(when);if(key===today)day++;if(key.slice(0,7)===month)monthly++}
  });
  [mobile.size,desktop.size,rent,waiting,day,monthly].forEach((v,i)=>put(ids[i],v.toLocaleString()));
  jdrRankData.interest=snap.docs.map(row=>row.data()).filter(d=>d.type==='rent_click'||d.type==='waiting_click');
  jdrRankRender();
 }catch(e){jdrRankData.interest=null;jdrRankRender();ids.forEach(id=>put(id,'—'));put('jdrTopInterest','V6 analytics unavailable: '+(e.code||e.message));status.textContent+=' V6 read access may need Firestore rules updated.';console.warn('V6 analytics',e)}
}

window.addEventListener('jdr:load-analytics',()=>{
  if(auth.currentUser?.uid===ADMIN_UID)jdrLoadVisitorAnalytics();
});

/* FIREBASE AUTHENTICATION */

// Smart Low-Read Admin: share snapshots only within a single startup cycle.
function jdrStartupRead(scope,name){
 if(!(scope instanceof Map))return getDocs(collection(db,name));
 if(!scope.has(name))scope.set(name,getDocs(collection(db,name)));
 return scope.get(name);
}
const ADMIN_UID="4APTlwgwMTNSsdpp76jWwDiEZxp1";
onAuthStateChanged(auth,user=>{
  if(!user){
    location.href="admin-login.html";
    return;
  }
  if(user.uid!==ADMIN_UID){
    jdrNotice("This account is not authorized to access the admin dashboard.");
    signOut(auth).then(()=>location.href="admin-login.html");
    return;
  }

  const startupReads=new Map();
  jdrStartWaitingNotifications();
  // Low-read V6.9: visitor analytics only loads when Analytics tab is opened.
  // jdrLoadVisitorAnalytics();
  jdrStartUnliAdmin();
  loadAdminReviews();
  psnLoad().then(()=>loadAdminGames(startupReads).then(()=>{v4RenderCalendar();renderPsnExpiryAlerts();return psnSyncFromGames();})).catch(console.error);
  loadBlacklist(startupReads);
  refreshCustomerSafetyAlerts(startupReads);
  v4LoadFinance().catch(console.error);
  v4RenderCalendar();
  loadActivityHistory(startupReads);
  loadBusinessOverview(startupReads);
  // Sync existing reservations once when admin opens dashboard.
  loadWaitingList(startupReads).catch(error=>console.error("Counter sync:",error));

  // V6.9: game list already loads in the psnLoad() chain above; no duplicate startup scan.
});

/* V6.8: No automatic full-collection polling. Changes are refreshed after admin actions. */

/* Admin dashboard navigation (formerly inline classic script). */
{
/* Premium Admin V2: presentation/navigation only. Preserve Firebase IDs and handlers. */
document.addEventListener('DOMContentLoaded',function(){
  const main=document.querySelector('main.container');
  if(!main||document.getElementById('jdrCleanNav'))return;
  main.querySelector('nav.v4-nav')?.remove();
  const sections=[
    ['overview','🏠 Overview','Rental status and urgent items at a glance'],
    ['analytics','📊 Analytics','Visitor activity, device reports and game interest'],
    ['games','🎮 Games','Manage games, prices and availability'],
    ['psn','📧 PSN Accounts','Saved accounts and game ownership'],
    ['rentals','👤 Rentals','Assignments, history and UNLI settings'],
    ['calendar','📅 Calendar','Returns and upcoming expiries'],
    ['finances','💰 Finances','Recorded income and expenses'],
    ['customers','🛡️ Customers','Waiting list, reviews and safety records']
  ];
  const nav=document.createElement('nav');nav.id='jdrCleanNav';nav.className='jdr-clean-nav';nav.setAttribute('aria-label','Admin workspace navigation');
  const pages={};
  sections.forEach(([key,label,desc])=>{
    const btn=document.createElement('button');btn.type='button';btn.textContent=label;btn.dataset.page=key;btn.setAttribute('aria-selected',String(key==='overview'));nav.appendChild(btn);
    const page=document.createElement('section');page.id='jdrClean_'+key;page.className='jdr-clean-page';page.hidden=key!=='overview';page.setAttribute('aria-label',label);
    const heading=document.createElement('h2');heading.textContent=label;page.appendChild(heading);
    const intro=document.createElement('p');intro.className='jdr-clean-intro';intro.textContent=desc;page.appendChild(intro);
    pages[key]=page;
  });
  main.insertBefore(nav,main.firstElementChild);
  Object.values(pages).forEach(page=>main.appendChild(page));
  const byId=id=>document.getElementById(id);
  const move=(node,key)=>{if(node)pages[key].appendChild(node)};
  const quick=byId('v4Psn');
  if(quick){
    const psnActions=document.createElement('section');psnActions.className='management-shortcuts';
    const rentalActions=document.createElement('section');rentalActions.className='management-shortcuts';
    const customerActions=document.createElement('section');customerActions.className='management-shortcuts';
    ['openPsnLibrary','openPsnPanel'].forEach(id=>{if(byId(id))psnActions.appendChild(byId(id))});
    ['openRentalPanel','jdr10Open'].forEach(id=>{if(byId(id))rentalActions.appendChild(byId(id))});
    ['openReviewsPanel','openBlacklistPanel','openMembersPanel'].forEach(id=>{if(byId(id))customerActions.appendChild(byId(id))});
    move(psnActions,'psn');move(rentalActions,'rentals');move(customerActions,'customers');
    quick.remove();
  }
  move(byId('jdrVisitorAnalytics'),'analytics');
  move(byId('v4Overview'),'overview');
  move(main.querySelector('h2.title'),'overview');
  move(main.querySelector('p.subtitle'),'overview');
  move(main.querySelector('section.stats'),'overview');
  move(byId('jdrFinder'),'overview');
  const priority=Array.from(main.querySelectorAll('section.priority-panel')).find(el=>el.id!=='psnExpiryCenter');
  move(priority,'overview');
  move(main.querySelector('section.business-panel:not(#jdrFinder)'),'overview');
  move(main.querySelector('section.history-panel'),'rentals');
  move(byId('psnExpiryCenter'),'calendar');
  move(byId('v4Calendar'),'calendar');
  move(byId('v4Finance'),'finances');
  move(byId('v4Games'),'games');
  move(main.querySelector('.v4-toolbar:has(#v4GameSearch)'),'games');
  move(byId('addGameButton'),'games');move(byId('gameGrid'),'games');
  const note=Array.from(main.children).find(el=>el.classList&&el.classList.contains('note'));move(note,'games');
  move(byId('jdrUnliAdmin'),'rentals');
  const waitingBtn=document.createElement('button');waitingBtn.type='button';waitingBtn.innerHTML='<strong>📋 Waiting List ↗</strong><small>View current waiting requests</small>';
  waitingBtn.addEventListener('click',()=>byId('waitingListCard')?.click());
  const customerActions=pages.customers.querySelector('.management-shortcuts');
  if(customerActions)customerActions.prepend(waitingBtn);
  const jump=document.createElement('div');jump.className='jdr-v2-quick';
  [['analytics','📊 Visitor Analytics'],['games','🎮 Manage Games'],['rentals','👤 Rental Records'],['customers','📋 Customer Tools']].forEach(([key,label])=>{
    const b=document.createElement('button');b.type='button';b.textContent=label;b.addEventListener('click',()=>selectPage(key));jump.appendChild(b);
  });
  pages.overview.insertBefore(jump,pages.overview.children[2]||null);
  const business=pages.overview.querySelector('.business-panel:not(#jdrFinder)');
  if(business){
    const details=document.createElement('details');details.className='jdr-v2-expand';
    const summary=document.createElement('summary');summary.textContent='🚀 Smart Business Reports — click to expand';
    business.parentNode.insertBefore(details,business);details.appendChild(summary);details.appendChild(business);
  }
  let jdrAnalyticsLastLoaded=0;
  function selectPage(key){
    if(!pages[key])return;
    Object.entries(pages).forEach(([id,page])=>{page.hidden=id!==key});
    // On-demand analytics: no Firestore visitor scans on every admin login.
    if(key==='analytics' && Date.now()-jdrAnalyticsLastLoaded>90000){
      jdrAnalyticsLastLoaded=Date.now();
      window.dispatchEvent(new Event('jdr:load-analytics'));
    }
    nav.querySelectorAll('button').forEach(btn=>btn.setAttribute('aria-selected',String(btn.dataset.page===key)));
    try{history.replaceState(null,'','#'+key)}catch(e){}
    window.scrollTo({top:0,behavior:'instant'});
  }
  nav.addEventListener('click',e=>{const btn=e.target.closest('button[data-page]');if(btn)selectPage(btn.dataset.page)});
  const hash=location.hash.slice(1);if(pages[hash])selectPage(hash);
});
}
// Shared pricing UI: retain existing HTML IDs without duplicate Firebase price fields.
(function setupSharedPricingUI() {
  function setup(prefix) {
    const trophy=document.getElementById(prefix+"MonthlyTrophy");
    const non=document.getElementById(prefix+"MonthlyNonTrophy");
    if(trophy&&non) {
      trophy.addEventListener("input",()=>{non.value=trophy.value;});
      non.readOnly=true;
      non.setAttribute("aria-label","Same as Trophy UNLI SWAP price");
      non.title="Automatically matches Trophy UNLI SWAP";
    }
    const keys=["WeeklyTrophy","WeeklyNonTrophy","TwoWeeksTrophy","TwoWeeksNonTrophy",
      "SingleMonthlyTrophy","SingleMonthlyNonTrophy","MonthlyTrophy","MonthlyNonTrophy"];
    for(const key of keys) {
      const input=document.getElementById(prefix+"Rentplay"+key);
      if(input) {
        input.disabled=true;
        const wrapper=input.closest(".price-field, .form-group, .field, label");
        input.style.display="none";
        const label=document.querySelector('label[for="'+input.id+'"]');
        if(label)label.style.display="none";
      }
    }
  }
  setup("new"); setup("manage");
})();
// V7.0 Smart Swap — same rental ID, no financial write.
const jdrSwapLabels={weekly:'1 Week',fortnight:'14 Days',single:'1 Month Single Game',unli:'1 Month UNLI SWAP'};
function jdrSwapWarning(r,day){
 if(r.status!=='rented'||!r.returnDate||r.returnDate<day)throw Error('Rental expired or not active.');
 if(!jdrSwapLabels[r.rentalPlan])throw Error('Configure rental plan first.');
 const dates=r.swapDates||[];
 if(r.rentalPlan==='single')return 'Single-game plan has no swaps.';
 if((r.rentalPlan==='weekly'&&dates.length>=1)||(r.rentalPlan==='fortnight'&&dates.length>=2))return 'Swap allowance used.';
 if(dates.some(d=>Date.parse(day)-Date.parse(d)<7*86400000))return 'Maximum one swap per rolling 7 days.';
 return '';
}
function jdrSwapFingerprint(r){return JSON.stringify([r.rentalPlan,r.swapDates||[],r.swapCount||0]);}
function jdrSwapApproval(warning){return new Promise(resolve=>{
 const d=document.createElement('dialog');d.className='jdr-premium-dialog';
 d.innerHTML='<div class="jdr-dialog-icon info">!</div><h2>Swap Limit Reached</h2><p></p><label>Reason for override (optional)<textarea rows="2" maxlength="500" style="width:100%;box-sizing:border-box"></textarea></label><label style="display:block;margin:12px 0"><input type="checkbox" style="width:auto"> I authorize this additional game swap.</label><div class="jdr-dialog-actions"><button type="button" class="jdr-dialog-cancel">Cancel</button><button type="button" disabled>Approve &amp; Continue Swap</button></div>';
 d.querySelector('p').textContent=warning+' Admin approval is required.';
 const check=d.querySelector('input'), buttons=d.querySelectorAll('button');let result=null;
 check.onchange=()=>buttons[1].disabled=!check.checked;
 buttons[0].onclick=()=>d.close();buttons[1].onclick=()=>{if(check.checked){result={reason:d.querySelector('textarea').value.trim()};d.close();}};
 document.body.append(d);d.addEventListener('close',()=>{d.remove();resolve(result);},{once:true});d.showModal();buttons[0].focus();
});}
// V10.12.5 — Admin-approved slot change, including same-game transfers.
function jdr125SwapTargets(r,slot,accounts,rentals,games){
 if(!['trophy','nonTrophy'].includes(slot)||(slot!==r.slot&&r.rentalPlan!=='unli'))return [];
 const targets=[];
 for(const a of accounts)for(const gid of new Set(a.gameIds||[])){
  if((gid===r.gameId&&slot===r.slot)||!games.has(gid)||games.get(gid).status==='upcoming')continue;
  if(!jdr10Free(a,slot,rentals))continue;
  targets.push({accountId:a.id,gameId:gid,slot});
 }
 return targets.sort((a,b)=>Number(b.gameId===r.gameId)-Number(a.gameId===r.gameId)||psnGameTitle(a.gameId).localeCompare(psnGameTitle(b.gameId)));
}
function jdr125SwapAffected(source,target,accounts){
 const result=new Map();
 const add=(gid,slot)=>{if(!result.has(gid))result.set(gid,new Set());result.get(gid).add(slot);};
 add(source.gameId,source.slot);add(target.gameId,target.slot);
 for(const a of accounts){if(a.id===source.accountId)for(const gid of a.gameIds||[])add(gid,source.slot);if(a.id===target.accountId)for(const gid of a.gameIds||[])add(gid,target.slot);}
 return result;
}
async function jdrOpenSwap(r){
 if(auth.currentUser?.uid!==ADMIN_UID)return;
 if(!jdrSwapLabels[r.rentalPlan]){jdrNotice('Configure the rental plan and previous swap dates in Edit Renter first.');return;}
 let warning;try{warning=jdrSwapWarning(r,todayISO());if(jdr93Overdue(r))throw Error('Rental expired or not active.');}catch(e){jdrNotice(e.message);return;}
 const approval=warning?await jdrSwapApproval(warning):null;if(warning&&!approval)return;
 const approvedFingerprint=jdrSwapFingerprint(r);
 const dlg=document.createElement('dialog');dlg.className='jdr-premium-dialog';dlg.style.cssText='width:min(92vw,480px);max-height:85vh;overflow:auto;background:#09172c;color:white;border:1px solid #31558d;border-radius:14px;padding:20px;box-sizing:border-box';
 dlg.innerHTML=`<div class="psn-panel"><h3>🔄 Smart Swap / Change Slot</h3><p id="jdrSwapInfo"></p><p id="jdrSwapSummary"></p><label>Target account type</label><select id="jdrSwapSlot"><option value="trophy">🏆 Trophy</option><option value="nonTrophy">🎮 Non-Trophy</option></select><label>Available game and PSN account</label><select id="jdrSwapTarget"></select><div id="jdrSwapSlotReview" hidden style="padding:12px;border:1px solid #8c7040;border-radius:10px;background:#302719;color:#ffe0a0;margin:10px 0"><strong>Admin-approved account type change</strong><p id="jdrSwapSlotWarning"></p><label>Reason for slot change <textarea id="jdrSwapSlotReason" rows="2" maxlength="500" placeholder="e.g. Approved Trophy upgrade" style="width:100%;box-sizing:border-box"></textarea></label><label><input type="checkbox" id="jdrSwapSlotApprove" style="width:auto"> I authorize this account type change with no additional charge.</label></div><label><input type="checkbox" id="jdrSwapProof" style="width:auto"> Verified return / disable proof and account access secured</label><p id="jdrSwapMessage" role="status" aria-live="polite"></p><button type="button" id="jdrSwapConfirm">Confirm swap</button> <button type="button" id="jdrSwapClose">Close</button></div>`;
 document.body.append(dlg);dlg.addEventListener('close',()=>dlg.remove());dlg.showModal();
 const q=id=>dlg.querySelector('#'+id),msg=q('jdrSwapMessage'),btn=q('jdrSwapConfirm'),close=q('jdrSwapClose'),slotInput=q('jdrSwapSlot'),targetInput=q('jdrSwapTarget');
 q('jdrSwapInfo').textContent=r.renterName+' • '+psnGameTitle(r.gameId)+' • '+psnSlotLabel(r.slot)+' • Expiry: '+jdr93Label(r.returnDate,r.returnAt);
 q('jdrSwapSummary').textContent=jdrSwapLabels[r.rentalPlan]+' • Recorded swaps: '+(r.swapCount||0)+(warning?' • Admin override approved':' • Eligible to swap');
 close.onclick=()=>dlg.close();dlg.addEventListener('cancel',e=>{if(close.disabled)e.preventDefault()});
 slotInput.value=r.slot;slotInput.disabled=r.rentalPlan!=='unli';
 let targets=[];
 function paintTargets(){
  const slot=slotInput.value,change=slot!==r.slot;
  targets=jdr125SwapTargets(r,slot,psnAccounts,psnRentals,gameCache);
  targetInput.replaceChildren();targetInput.append(new Option('Select available game / account',''));
  for(const [i,t] of targets.entries()){const a=psnAccounts.find(x=>x.id===t.accountId);targetInput.append(new Option((t.gameId===r.gameId?'Same game • ':'')+psnGameTitle(t.gameId)+' — '+(a?.email||'')+' — '+psnSlotLabel(t.slot),String(i)));}
  q('jdrSwapSlotReview').hidden=!change;q('jdrSwapSlotApprove').checked=false;q('jdrSwapSlotReason').value='';q('jdrSwapProof').checked=false;
  q('jdrSwapSlotWarning').textContent=psnSlotLabel(r.slot)+' → '+psnSlotLabel(slot)+'. Counts as a swap. Original rental expiry, payment and deposit remain unchanged. This is an admin-only exception; the customer cannot authorize it.';
  msg.textContent=targets.length?'':'No eligible free account slots. Refresh rentals and retry.';btn.disabled=!targets.length;
 }
 slotInput.onchange=paintTargets;targetInput.onchange=()=>{q('jdrSwapProof').checked=false;q('jdrSwapSlotApprove').checked=false;};paintTargets();
 btn.onclick=async()=>{
  if(!targetInput.value){msg.textContent='Select an available game and PSN account first.';return;}
  const target=targets[Number(targetInput.value)];if(!target)return;
  if(!q('jdrSwapProof').checked){msg.textContent='Verify return proof first.';return;}
  const slotChanged=target.slot!==r.slot,slotReason=q('jdrSwapSlotReason').value.trim();
  if(slotChanged&&(!q('jdrSwapSlotApprove').checked||!slotReason)){msg.textContent='Enter a reason and explicitly approve the account type change.';return;}
  btn.disabled=close.disabled=slotInput.disabled=targetInput.disabled=true;
  try{
   const day=todayISO();if(auth.currentUser?.uid!==ADMIN_UID)throw Error('Admin access required.');
   // Capture public revisions before reading fresh account/rental inventory.
   const gs=await getDocsFromServer(collection(db,'games'));
   const [as,rs]=await Promise.all([getDocsFromServer(collection(db,'psnAccounts')),getDocsFromServer(collection(db,'psnRentals'))]);
   const initialAccounts=as.docs.map(d=>({id:d.id,...d.data()})),initialRentals=rs.docs.map(d=>({id:d.id,...d.data()}));
   const sourceAccount=initialAccounts.find(a=>a.id===r.accountId),targetAccount=initialAccounts.find(a=>a.id===target.accountId);
   if(!sourceAccount||!targetAccount||!(sourceAccount.gameIds||[]).includes(r.gameId)||!(targetAccount.gameIds||[]).includes(target.gameId))throw Error('Source or target inventory changed. Refresh rentals.');
   if(!await jdr91Review(r.renterName,r.memberUid,initialRentals.filter(x=>x.id!==r.id),r.phoneNumber))return;
   const affected=jdr125SwapAffected(r,target,initialAccounts),baselines=new Map(gs.docs.map(d=>[d.id,d]));
   for(const gid of [r.gameId,target.gameId])if(!baselines.has(gid)||baselines.get(gid).data().status==='upcoming')throw Error('Rental or game unavailable.');
   // Include every owner and all of their rentals, even when another game occupies a shared account slot.
   const ar=as.docs.filter(d=>(d.data().gameIds||[]).some(g=>affected.has(g))).map(d=>d.ref),ownerIds=new Set(ar.map(x=>x.id));
   const rr=rs.docs.filter(d=>d.id!==r.id&&ownerIds.has(d.data().accountId)).map(d=>d.ref);
   const gids=[...affected.keys()].filter(gid=>baselines.has(gid)&&baselines.get(gid).data().status!=='upcoming');
   const gr=gids.map(g=>baselines.get(g).ref),ref=doc(db,'psnRentals',r.id),hr=doc(collection(db,'psnRentalHistory'));
   await runTransaction(db,async tx=>{
    const [current,...rest]=await Promise.all([tx.get(ref),...gr.map(x=>tx.get(x)),...ar.map(x=>tx.get(x)),...rr.map(x=>tx.get(x))]);
    if(!current.exists())throw Error('Rental unavailable.');const f=current.data();
    await jdr91MemberGuard(tx,f.memberUid);
    if(jdr90RentalFingerprint(f)!==jdr90RentalFingerprint(r))throw Error('Rental changed. Refresh rentals.');
    const liveWarning=jdrSwapWarning(f,day);if(jdr93Overdue(f)||todayISO()!==day)throw Error('Rental expiry or swap date changed. Reopen to review.');
    if(jdrSwapFingerprint(f)!==approvedFingerprint||liveWarning!==warning)throw Error('Swap eligibility changed. Close and reopen to review.');if(liveWarning&&!approval)throw Error('Admin approval required.');
    if(!['trophy','nonTrophy'].includes(target.slot)||(target.slot!==f.slot&&(f.rentalPlan!=='unli'||!slotChanged||!slotReason)))throw Error('Slot change not authorized.');
    const gameSnaps=rest.slice(0,gr.length),accounts=rest.slice(gr.length,gr.length+ar.length).filter(x=>x.exists()).map(x=>({id:x.id,...x.data()})),others=rest.slice(gr.length+ar.length).filter(x=>x.exists()).map(x=>({id:x.id,...x.data()}));
    for(const snap of gameSnaps){if(!snap.exists()||jdr10Revision(snap.data())!==jdr10Revision(baselines.get(snap.id).data()))throw Error('Inventory changed. Close, refresh rentals and retry.');}
    const oldOwner=accounts.find(a=>a.id===f.accountId),newOwner=accounts.find(a=>a.id===target.accountId);
    if(!oldOwner||!(oldOwner.gameIds||[]).includes(f.gameId)||jdr10Sold(oldOwner,f.slot)||others.some(x=>x.accountId===f.accountId&&x.slot===f.slot&&x.status!=='returned'))throw Error('Source slot has conflicting or protected inventory.');
    if(!newOwner||!(newOwner.gameIds||[]).includes(target.gameId)||!jdr10Free(newOwner,target.slot,others))throw Error('Target slot no longer available or permanently sold.');
    const freshAffected=jdr125SwapAffected(f,target,accounts);
    const key=m=>JSON.stringify([...m].map(([g,slots])=>[g,[...slots].sort()]).sort((a,b)=>a[0].localeCompare(b[0])));
    if(key(freshAffected)!==key(affected))throw Error('Linked games changed. Refresh rentals and retry.');
    const dates=[...(f.swapDates||[]),day],next={...f,...target,gameName:psnGameTitle(target.gameId),swapDates:dates,swapCount:dates.length};
    const nextRentals=[...others,{...next,id:r.id}];
    for(const snap of gameSnaps){const changes={};for(const slot of affected.get(snap.id)){const pub=jdrPublicSlotFromRentals(snap.id,slot,accounts,nextRentals);if(!pub)throw Error('Cannot verify public slot capacity.');Object.assign(changes,jdr10PublicFields(slot,pub));}tx.update(snap.ref,{...jdr10OverallPatch(snap.data(),changes),updatedAt:serverTimestamp()});}
    tx.update(ref,{...target,gameName:next.gameName,swapDates:dates,swapCount:dates.length,updatedAt:serverTimestamp()});
    if(f.memberUid)jdr85History(tx,f.memberUid,r.id,next);
    tx.set(hr,{action:'Game Swap',rentalId:r.id,memberUid:f.memberUid||'',accountId:target.accountId,gameId:target.gameId,gameName:next.gameName,slot:target.slot,renterName:f.renterName,previousGameId:f.gameId,previousAccountId:f.accountId,previousSlot:f.slot,adminOverride:!!liveWarning||slotChanged,overrideReason:[liveWarning?approval?.reason||'':'',slotChanged?'Slot change: '+slotReason:''].filter(Boolean).join(' | '),overrideWarning:[liveWarning,slotChanged?'Admin-approved account type change':''].filter(Boolean).join(' | '),approvedBy:liveWarning||slotChanged?auth.currentUser.uid:'',details:psnGameTitle(f.gameId)+' ('+psnSlotLabel(f.slot)+') → '+next.gameName+' ('+psnSlotLabel(target.slot)+'); expiry '+f.returnDate+'; no payment',createdAt:serverTimestamp()});
   });
   dlg.close();psnClearRental();await Promise.allSettled([loadAdminGames(),psnLoad()]);jdrNotice(psnGameTitle(r.gameId)+' ('+psnSlotLabel(r.slot)+') → '+psnGameTitle(target.gameId)+' ('+psnSlotLabel(target.slot)+')\nExpiry: '+jdr93Label(r.returnDate,r.returnAt)+'\nAdditional charge: ₱0.00\nRecorded swaps: '+((r.swapDates||[]).length+1)+'\nOriginal expiry, payment and deposit retained.\nSwap history ID: '+hr.id,'Swap Successful!','success');
  }catch(e){msg.textContent=e.message||String(e);}finally{btn.disabled=!targets.length;close.disabled=targetInput.disabled=false;slotInput.disabled=r.rentalPlan!=='unli';}
 };
}

// V7.1 premium dialogs; confirmations remain explicitly awaited.
function jdrDialog(message,title,kind,ask=false){return new Promise(resolve=>{
 const d=document.createElement('dialog');d.className='jdr-premium-dialog';
 const icon=document.createElement('div');icon.className='jdr-dialog-icon '+kind;icon.textContent=kind==='success'?'✓':kind==='error'?'!':ask?'?':'i';
 const heading=document.createElement('h2');heading.textContent=title;
 const body=document.createElement('p');body.textContent=String(message);
 const actions=document.createElement('div');actions.className='jdr-dialog-actions';
 let result=false;const button=document.createElement('button');button.type='button';button.textContent=ask?'Confirm':'Done';button.onclick=()=>{result=true;d.close();};
 if(ask){const cancel=document.createElement('button');cancel.type='button';cancel.textContent='Cancel';cancel.className='jdr-dialog-cancel';cancel.onclick=()=>d.close();actions.append(cancel);}
 actions.append(button);d.append(icon,heading,body,actions);document.body.append(d);d.addEventListener('close',()=>{d.remove();resolve(result);},{once:true});d.showModal();if(ask)actions.firstChild.focus();else button.focus();
});}
let jdrNoticeQueue=Promise.resolve();
function jdrNotice(message,title,kind){const m=String(message);kind=kind||(/unable|failed|error|not authorized|cannot|invalid/i.test(m)?'error':/success|saved|updated|confirmed|deleted|cleared/i.test(m)?'success':'info');jdrNoticeQueue=jdrNoticeQueue.then(()=>jdrDialog(m,title||(kind==='success'?'Action Successful':kind==='error'?'Action Failed':'Admin Notice'),kind)).catch(console.error);}
function jdrConfirm(message){return jdrDialog(message,'Confirm Action','info',true);}

// V9.0.2 — member action dialogs (presentation only).
function jdr902Form(title,member,fields,validate,submitLabel='Confirm'){
 return new Promise(resolve=>{
 const d=document.createElement('dialog');d.style.cssText='width:min(440px,calc(100% - 32px));max-height:85vh;overflow:auto;background:#0b1830;color:#e7f1ff;border:1px solid #315d8c;border-radius:18px;padding:24px;box-shadow:0 24px 90px #000a;box-sizing:border-box';
 const style=document.createElement('style');style.textContent='dialog.jdr902::backdrop{background:#020817c9;backdrop-filter:blur(4px)}';d.className='jdr902';d.append(style);
 const add=(tag,text,parent=d)=>{const e=document.createElement(tag);e.textContent=text;parent.append(e);return e;};
 add('small','JDIGITALS MEMBERS CLUB').style.cssText='color:#8ab9ec;letter-spacing:2px;font-weight:700';add('h2',title);add('p',member).style.color='#a9c4e4';
 const form=document.createElement('form');d.append(form);const inputs={};
 for(const f of fields){const label=add('label',f.label,form);label.style.cssText='display:block;margin:14px 0 6px;font-weight:600';const e=document.createElement(f.options?'select':f.type==='textarea'?'textarea':'input');if(f.options){for(const o of f.options){const opt=new Option(o.label,o.value);opt.disabled=!!o.disabled;e.append(opt);}}else if(f.type!=='textarea'){e.type=f.type||'text';if(f.type==='number')e.step='1';}e.value=f.value??'';e.required=true;e.style.cssText='display:block;width:100%;box-sizing:border-box;background:#071225;color:#e7f1ff;border:1px solid #315d8c;border-radius:9px;padding:12px;font:inherit';label.append(e);inputs[f.key]=e;}
 const error=add('p','',form);error.style.color='#ff9cae';error.setAttribute('role','alert');const actions=add('div','',form);actions.style.cssText='display:flex;gap:10px;justify-content:flex-end;margin-top:20px';
 const cancel=add('button','Cancel',actions);cancel.type='button';cancel.onclick=()=>d.close();const ok=add('button',submitLabel,actions);ok.type='submit';for(const b of [cancel,ok])b.style.cssText='padding:11px 18px;border-radius:9px;border:1px solid #3974af;color:white;background:'+(b===ok?'#1264d9':'#172b46');
 let result=null;form.onsubmit=e=>{e.preventDefault();try{result=validate(Object.fromEntries(Object.entries(inputs).map(([k,v])=>[k,v.value])));d.close();}catch(err){error.textContent=err.message;}};d.addEventListener('close',()=>{d.remove();resolve(result);},{once:true});document.body.append(d);d.showModal();
 });
}
function jdr902History(card,records){const old=card.querySelector('.jdr902-history');if(old)old.remove();const box=document.createElement('section');box.className='jdr902-history';box.style.cssText='margin-top:16px;max-height:320px;overflow:auto;border:1px solid #294e74;border-radius:12px;padding:12px';psnLine(box,'strong','Recent points & violation history');if(!records.length)psnLine(box,'p','No history yet.');for(const x of records){const row=document.createElement('div');row.style.cssText='padding:12px 0;border-bottom:1px solid #294e74';const n=Number(x.delta||0);const h=psnLine(row,'strong',String(x.kind||'Activity').toUpperCase()+' · '+(n>0?'+':'')+n+' pts');psnLine(row,'small',x.createdAt?.toDate?.().toLocaleString('en-PH',{timeZone:'Asia/Manila'})||'Time unavailable');psnLine(row,'p',x.reason||x.rentalId||'');box.append(row);}card.append(box);}

/* V10.9A — Member rental profile. Private, on-demand, no background listener. */
// V10.9A.1: estimate only; the existing completion transaction remains authoritative.
function jdr109RewardEstimate(reward,r){
 if(r.permanentSaleId)return {label:'Not eligible — permanent conversion'};
 if(r.rewardBlockedAtReturn)return {label:'Rewards blocked at return'};
 if(!reward||reward.status!=='active')return {label:'Active membership required'};
 const paid=r.estimatePaid,life=Number(reward.lifetimePoints||0);
 if(!Number.isFinite(paid)||paid<=0||!Number.isSafeInteger(life)||life<0)return {label:'Payment or membership data needs review'};
 const mult=life>=10000?2:life>=5000?1.5:life>=2500?1.25:life>=1000?1.1:1;
 const rank=life>=10000?'Legendary Gamer':life>=5000?'Platinum Gamer':life>=2500?'Gold Gamer':life>=1000?'Silver Gamer':'Bronze Gamer';
 const points=Math.floor(Math.floor(paid/10)*mult+1e-9);
 if(!Number.isSafeInteger(points))return {label:'Payment data needs review'};
 return {points,mult,rank};
}
function jdr109MemberProfile(card,member,heading,manage,reward){
 const uid=member.uid;
 const toggle=document.createElement('button');toggle.type='button';toggle.className='jdr109-member-toggle';
 const name=member.fullName||'Member', initials=name.trim().split(/\s+/).slice(0,2).map(s=>s[0]?.toUpperCase()||'').join('')||'M';
 const avatar=psnLine(toggle,'span',initials);avatar.className='jdr120-avatar';avatar.dataset.rank=String(reward?.rank||'Bronze').split(' ')[0];
 const identity=psnLine(toggle,'span','');identity.className='jdr120-identity';psnLine(identity,'strong',name);psnLine(identity,'small',(reward?.rank||'Pending')+' · '+(reward?.archived?'Archived':reward?.status||'Pending'));
 const pts=psnLine(toggle,'span','');pts.className='jdr120-points';psnLine(pts,'strong',String(reward?.points??'—'));psnLine(pts,'small','points');const arrow=psnLine(toggle,'span','▾');arrow.className='jdr120-chevron';
 toggle.setAttribute('aria-expanded','false');heading.replaceWith(toggle);card.classList.add('jdr120-member');
 const meta=document.createElement('div');meta.className='jdr120-meta';meta.hidden=true;
 for(const n of [...card.children])if(n!==toggle&&n!==manage)meta.append(n);toggle.after(meta);manage.hidden=true;
 const panel=document.createElement('section');panel.className='jdr109-profile';panel.hidden=true;manage.before(panel);
 let serial=0;
 function format(date,exact){const t=Date.parse(exact||'');return Number.isFinite(t)?new Date(t).toLocaleString('en-PH',{timeZone:'Asia/Manila',month:'short',day:'numeric',year:'numeric',hour:'numeric',minute:'2-digit'})+' PHT':(date||'Not recorded')+(date?' · Time not recorded':'');}
 function remaining(r){const t=Date.parse(r.returnAt||'');if(!Number.isFinite(t))return 'Exact return time not recorded';const diff=t-Date.now();if(diff<=0)return 'Expiry reached · Awaiting confirmed return';const mins=Math.ceil(diff/60000);return Math.floor(mins/1440)+'d '+Math.floor(mins%1440/60)+'h '+(mins%60)+'m remaining';}
 function rentalRow(parent,r,active){const box=document.createElement('div');box.className='jdr109-rental';parent.append(box);
  psnLine(box,'strong',psnGameTitle(r.gameId)==='Unknown / deleted game'?(r.gameName||'Unknown / deleted game'):psnGameTitle(r.gameId));
  psnLine(box,'small',psnSlotLabel(r.slot)+' · '+(jdrSwapLabels[r.rentalPlan]||'Plan not recorded'));
  psnLine(box,'small','Start: '+format(r.startDate,r.startAt));psnLine(box,'small','Expected return: '+format(r.returnDate,r.returnAt));
  if(active){const state=psnLine(box,'small',remaining(r));state.className=jdr93Overdue(r)?'jdr109-overdue':'jdr109-active';}
  else psnLine(box,'small',r.permanentSaleId?'Converted to Permanent':(r.status||'Unknown status'));
  if(Number.isFinite(r.estimatePaid))psnLine(box,'small','Recorded rental payments: '+money(r.estimatePaid));
  if(Number.isFinite(r.swapCount))psnLine(box,'small','Recorded swaps: '+r.swapCount);
  const rewardBox=document.createElement('section');rewardBox.className='jdr109-reward';box.append(rewardBox);
  psnLine(rewardBox,'strong','🎁 Rental Rewards');
  if(active){
   const estimate=jdr109RewardEstimate(reward,r);
   if(estimate.points!==undefined){
    const value=psnLine(rewardBox,'strong','+'+estimate.points.toLocaleString('en-PH')+' Estimated Reward Points');value.className='jdr109-reward-value';
    psnLine(rewardBox,'small',estimate.rank+' · '+estimate.mult+'× multiplier · Pending rewards');
    psnLine(rewardBox,'small','Based on recorded rental payments and current loaded rank. Final points depend on verified eligible payments, active membership and confirmed return.');
   }else psnLine(rewardBox,'small',estimate.label+' · No estimate available.');
  }else if(r.permanentSaleId){psnLine(rewardBox,'small','Permanent conversion — no automatic return rewards.');}
  else if(r.status==='returned'){
   const state=psnLine(rewardBox,'small','Reward credit status not checked.');
   const check=document.createElement('button');check.type='button';check.textContent='Check reward status';rewardBox.append(check);
   check.onclick=async()=>{
    if(auth.currentUser?.uid!==ADMIN_UID||!r.id||r.memberUid!==uid)return;
    check.disabled=true;state.textContent='Checking reward ledger…';
    try{
     const snap=await getDocFromServer(doc(db,'memberPointsHistory',uid,'records','rental_'+r.id));
     if(!rewardBox.isConnected||auth.currentUser?.uid!==ADMIN_UID)return;
     const credit=snap.data();
     if(snap.exists()&&credit.kind==='rental'&&credit.rentalId===r.id&&Number.isSafeInteger(credit.delta)&&credit.delta>=0){state.textContent='✓ Reward credited: +'+credit.delta.toLocaleString('en-PH')+' points';state.className='jdr109-credited';}
     else if(snap.exists()){state.textContent='Reward ledger record exists — review details before crediting.';state.className='';}
     else{state.textContent=r.rewardBlockedAtReturn?'Not credited — blocked at return.':'No reward credit recorded — review eligibility before crediting.';state.className='';}
    }catch(e){if(rewardBox.isConnected&&auth.currentUser?.uid===ADMIN_UID){state.textContent='Unable to verify reward status. Retry.';state.className='';}}
    finally{check.disabled=false;}
   };
  }else{psnLine(rewardBox,'small','Reward eligibility requires a confirmed return.');}
 }
 async function load(force=false){const ticket=++serial;panel.replaceChildren();if(auth.currentUser?.uid!==ADMIN_UID)return;
  const note=psnLine(panel,'small','Loading linked rentals…');
  try{let rows,source;
   if(!force&&jdrFinderLoadedAt&&!jdrFinderFailed&&!jdrFinderLoading&&Date.now()-jdrFinderLoadedAt.getTime()<60000){rows=psnRentals.filter(r=>r.memberUid===uid);source='Dashboard records · '+jdrFinderLoadedAt.toLocaleTimeString('en-PH',{timeZone:'Asia/Manila'})+' PHT';}
   else{const snap=await getDocsFromServer(query(collection(db,'psnRentals'),where('memberUid','==',uid)));rows=snap.docs.map(d=>({...d.data(),id:d.id}));source='Checked from Firebase · '+new Date().toLocaleTimeString('en-PH',{timeZone:'Asia/Manila'})+' PHT';}
   if(ticket!==serial||!panel.isConnected||panel.hidden||auth.currentUser?.uid!==ADMIN_UID)return;
   panel.replaceChildren();const header=document.createElement('div');header.className='jdr109-profile-head';panel.append(header);psnLine(header,'strong','🎮 Currently Renting');const refresh=document.createElement('button');refresh.type='button';refresh.textContent='Refresh rentals';refresh.onclick=()=>load(true);header.append(refresh);psnLine(panel,'small',source+' · Not a live feed');
   const active=rows.filter(r=>r.status==='rented'&&!r.permanentSaleId).sort((a,b)=>String(a.returnDate||'').localeCompare(String(b.returnDate||''))||String(a.returnAt||'').localeCompare(String(b.returnAt||'')));
   psnLine(panel,'small',active.length+' active linked rental(s)');if(!active.length)psnLine(panel,'p','No active linked rentals found. For an existing unlinked renter, use Manage member → Link rental, then Refresh rentals.');
   for(const r of active)rentalRow(panel,r,true);
   const old=rows.filter(r=>!active.includes(r)).sort((a,b)=>String(b.returnDate||'').localeCompare(String(a.returnDate||'')));const history=document.createElement('details');history.className='jdr109-history';panel.append(history);psnLine(history,'summary','Rental history ('+old.length+')');if(!old.length)psnLine(history,'p','No previous linked rentals.');for(const r of old)rentalRow(history,r,false);
  }catch(e){if(ticket!==serial||!panel.isConnected||panel.hidden||auth.currentUser?.uid!==ADMIN_UID)return;note.textContent='Unable to load rental profile: '+e.message;const retry=document.createElement('button');retry.type='button';retry.textContent='Retry';retry.onclick=()=>load(true);panel.append(retry);}
 }
 function close(){panel.hidden=true;meta.hidden=true;manage.hidden=true;manage.open=false;toggle.setAttribute('aria-expanded','false');serial++;panel.replaceChildren();card.querySelector('.jdr902-history')?.remove();}
 card.jdr120Close=close;
 toggle.onclick=()=>{if(auth.currentUser?.uid!==ADMIN_UID)return;if(!panel.hidden){close();return;}for(const c of card.parentElement.querySelectorAll('.jdr120-member'))if(c!==card)c.jdr120Close?.();panel.hidden=false;meta.hidden=false;manage.hidden=false;toggle.setAttribute('aria-expanded','true');load();};
}


/* V10.12 — compact directory, guarded archive and unused profile deletion. */
function jdr120Stats(el,members,rewards){
 el.replaceChildren();const active=members.filter(m=>rewards.get(m.uid)?.status==='active'&&!rewards.get(m.uid)?.archived).length, archived=members.filter(m=>rewards.get(m.uid)?.archived).length;
 for(const [label,n] of [['Members',members.length],['Active',active],['Points',[...rewards.values()].reduce((s,r)=>s+Number(r.points||0),0)],['Archived',archived]]){const tile=psnLine(el,'span','');psnLine(tile,'strong',String(n));psnLine(tile,'small',label);}
}
function jdr120Guard(){if(auth.currentUser?.uid!==ADMIN_UID)throw Error('Admin only');}
async function jdr120HasActive(uid){const snap=await getDocsFromServer(query(collection(db,'psnRentals'),where('memberUid','==',uid)));return snap.docs.some(d=>d.data().status==='rented'&&!d.data().permanentSaleId);}
async function jdr120Archive(m,archive){
 jdr120Guard();const uid=m.uid,ref=doc(db,'memberRewards',uid);
 if(archive&&await jdr120HasActive(uid))throw Error('Active linked rental: complete the return before archiving.');
 const reason=await jdr902Form(archive?'Archive member':'Restore member',m.fullName||'Member',[{key:'reason',label:'Reason',type:'textarea'}],v=>{if(!v.reason.trim()||v.reason.trim().length>300)throw Error('Enter a reason (up to 300 characters).');return v.reason.trim();},archive?'Archive member':'Restore member');if(!reason)return;
 if(!await jdrConfirm(archive?'Archive this membership? Rewards and new linked rentals will be blocked; existing history and vouchers are retained.':'Restore this membership to its previous status? Existing safety restrictions remain.'))return;
 if(archive&&await jdr120HasActive(uid))throw Error('Active linked rental: complete the return first.');
 await runTransaction(db,async tx=>{const s=await tx.get(ref);if(!s.exists())throw Error('Membership not activated.');const r=s.data();if(r.deletionPending)throw Error('Deletion review pending; resolve first.');if(archive){if(r.archived)throw Error('Already archived.');tx.update(ref,{archived:true,archivedPreviousStatus:r.status,archiveReason:reason,archivedAt:serverTimestamp(),status:'suspended',updatedAt:serverTimestamp()});}else{if(!r.archived||!['active','warning','suspended','blacklisted'].includes(r.archivedPreviousStatus))throw Error('Archive record needs review.');tx.update(ref,{archived:false,status:r.archivedPreviousStatus,restoreReason:reason,restoredAt:serverTimestamp(),updatedAt:serverTimestamp()});}});
 jdrNotice(archive?'Member archived. Records preserved.':'Member restored.','Membership updated','success');
}
// Conservative checks: even zero-balance users with history are not eligible for deletion.
async function jdr120DeleteCheck(uid){
 const direct=['memberRewardVouchers','memberRedemptionRequests','memberVouchers','memberRentalHistory','memberPointsHistory'].map(c=>doc(db,c,uid));direct.push(doc(db,'customerSafety','member_'+uid));
 const checks=[query(collection(db,'psnRentals'),where('memberUid','==',uid),limit(1)),query(collection(db,'vipCampaignClaims'),where('memberUid','==',uid),limit(1)),query(collection(db,'memberViolations'),where('memberUid','==',uid),limit(1)),query(collection(db,'memberViolations'),where('uid','==',uid),limit(1)),query(collection(db,'psnRentalHistory'),where('memberUid','==',uid),limit(1)),query(collection(db,'customerSafety'),where('memberUid','==',uid),limit(1)),...['memberVouchers','memberRentalHistory','memberPointsHistory','memberRewardVoucherHistory'].map(c=>query(collection(db,c,uid,'records'),limit(1)))];
 const results=await Promise.all([...direct.map(ref=>getDocFromServer(ref)),...checks.map(q=>getDocsFromServer(q))]);
 if(results.some((s,i)=>i<direct.length?s.exists():!s.empty))throw Error('Member has linked rentals, rewards, vouchers or safety/history records. Archive instead.');
}
function jdr120Unused(r){return !r||(r.points===0&&r.lifetimePoints===0&&r.completedRentals===0&&['active','suspended'].includes(r.status)&&!r.birthdayVerifiedAt&&!r.verifiedBirthday&&!r.rewardBlockedAtReturn);}
async function jdr120RecoverDelete(uid){
 jdr120Guard();if(!await jdrConfirm('Recover this membership from an interrupted deletion? Only do this if no other administrator is currently deleting this member. No history will be removed.'))return;
 const pr=doc(db,'members',uid),rr=doc(db,'memberRewards',uid),tomb=doc(db,'memberDeletedProfiles',uid);
 await runTransaction(db,async tx=>{const [a,b,c]=await Promise.all([tx.get(pr),tx.get(rr),tx.get(tomb)]);const r=b.data();if(!a.exists()||c.exists()||!r?.deletionPending||!jdr120Unused(r))throw Error('Profile needs manual review.');if(r.deletionHadReward===false)tx.delete(rr);else if(r.deletionHadReward===true&&['active','suspended'].includes(r.deletionPreviousStatus))tx.update(rr,{status:r.deletionPreviousStatus,deletionPending:false,updatedAt:serverTimestamp()});else throw Error('Previous membership status unknown; manual review required.');});
 jdrNotice('Membership deletion lock cleared.');
}
async function jdr120Delete(m){
 jdr120Guard();const uid=m.uid;if(uid===ADMIN_UID)throw Error('Cannot delete the admin membership from this screen.');const pr=doc(db,'members',uid),rr=doc(db,'memberRewards',uid),tomb=doc(db,'memberDeletedProfiles',uid);
 const [profile,reward]=await Promise.all([getDocFromServer(pr),getDocFromServer(rr)]);if(!profile.exists())throw Error('Member missing. Refresh.');
 if(!jdr120Unused(reward.data()))throw Error('Member has points, history or a restricted profile. Archive instead.');
 await jdr120DeleteCheck(uid);
 const confirm=await jdr902Form('Delete unused member',m.fullName||'Member',[{key:'confirm',label:'Type DELETE to confirm. This removes the Firestore profile, not the Firebase Authentication login.',type:'text'}],v=>{if(v.confirm!=='DELETE')throw Error('Type DELETE exactly.');return true;},'Review deletion');if(!confirm)return;
 if(!await jdrConfirm('Permanently remove this unused membership profile? Login recreation will be blocked. Existing rental and financial records will never be deleted by this action.'))return;
 // Freeze eligibility before rechecking collections. Admins must not concurrently edit the same member.
 const previous=await runTransaction(db,async tx=>{const [a,b,c]=await Promise.all([tx.get(pr),tx.get(rr),tx.get(tomb)]);if(!a.exists()||c.exists()||!jdr120Unused(b.data())||b.data()?.deletionPending)throw Error('Member changed. Refresh.');const prior=b.exists()?b.data():null;if(prior)tx.update(rr,{status:'suspended',deletionPending:true,deletionPreviousStatus:prior.status,deletionHadReward:true,updatedAt:serverTimestamp()});else tx.set(rr,{points:0,lifetimePoints:0,completedRentals:0,rank:'Bronze Gamer',status:'suspended',deletionPending:true,deletionHadReward:false,updatedAt:serverTimestamp()});return prior;});
 try{
  await jdr120DeleteCheck(uid);
  await runTransaction(db,async tx=>{const [a,b,c]=await Promise.all([tx.get(pr),tx.get(rr),tx.get(tomb)]);if(!a.exists()||!b.exists()||c.exists()||b.data().deletionPending!==true||!jdr120Unused(b.data()))throw Error('Member changed; deletion stopped.');tx.set(tomb,{deletedAt:serverTimestamp(),actor:ADMIN_UID});tx.delete(pr);tx.delete(rr);});
 }catch(e){
  try{await runTransaction(db,async tx=>{const [a,b,c]=await Promise.all([tx.get(pr),tx.get(rr),tx.get(tomb)]);if(a.exists()&&!c.exists()&&b.data()?.deletionPending===true&&jdr120Unused(b.data())){if(previous)tx.set(rr,{...previous,updatedAt:serverTimestamp()});else tx.delete(rr);}});}catch(restore){throw Error('Deletion stopped. Profile may remain suspended for safety; review before retrying. '+restore.message);}
  throw e;
 }
 jdrNotice('Unused membership profile deleted. Remove its Firebase Authentication user separately if required.','Member deleted','success');
}

/* V8.2 Members management — on-demand reads, admin-only transactions */
{
 const host=$('jdrMembersList'), msg=$('jdrMembersMessage');
 let members=[], rewards=new Map(), busy=false, page=0;
 const filterBox=document.createElement('details');filterBox.className='jdr120-filters';psnLine(filterBox,'summary','Filters & sorting');const tools=document.createElement('div');tools.className='jdr120-filter-grid';filterBox.append(tools);host.before(filterBox);
 const select=(values)=>{const e=document.createElement('select');for(const [v,l] of values)e.add(new Option(l,v));tools.append(e);e.onchange=()=>{page=0;render();};return e;};
 const statusFilter=select([['all','All statuses'],['active','Active'],['pending','Pending'],['warning','Warning'],['suspended','Suspended'],['blacklisted','Blacklisted'],['archived','Archived']]);
 const rankFilter=select([['all','All ranks'],...['Bronze','Silver','Gold','Platinum','Legendary'].map(x=>[x+' Gamer',x])]);
 const sortFilter=select([['name','Alphabetical'],['points','Highest points'],['new','Newest']]);
 const pager=document.createElement('div');pager.style.cssText='display:flex;gap:10px;align-items:center;justify-content:space-between';host.after(pager);

 const rank=n=>n>=10000?'Legendary Gamer':n>=5000?'Platinum Gamer':n>=2500?'Gold Gamer':n>=1000?'Silver Gamer':'Bronze Gamer';
 const multiplier=n=>n>=10000?2:n>=5000?1.5:n>=2500?1.25:n>=1000?1.1:1;
 const guard=()=>{if(auth.currentUser?.uid!==ADMIN_UID)throw Error('Admin access required.');};
 const ref=u=>doc(db,'memberRewards',u);
 const ledger=(u,id)=>doc(db,'memberPointsHistory',u,'records',id);
 const base={points:0,lifetimePoints:0,completedRentals:0,status:'active',rank:'Bronze Gamer'};
 async function load(){guard();const [a,b]=await Promise.all([getDocs(collection(db,'members')),getDocs(collection(db,'memberRewards'))]);members=a.docs.map(d=>({...d.data(),uid:d.id}));rewards=new Map(b.docs.map(d=>[d.id,d.data()]));render();await redemptionQueue84();}
 async function action(fn,button=null,label='Member action'){
  if(busy){if(button)jdrNotice('Another member action is in progress. Please try again when it finishes.','Please wait','info');return;}
  busy=true;msg.textContent='Working…';
  const original=button?.textContent;
  if(button){button.disabled=true;button.textContent='Checking…';}
  try{guard();await fn();msg.textContent='Action finished.';}
  catch(e){const message=e?.message||String(e);msg.textContent=message;jdrNotice(message,label==='Archive member'||label==='Delete member'?'Member action blocked':'Action failed','error');}
  finally{busy=false;if(button){button.disabled=false;button.textContent=original;}}
 }
 function button(parent,label,fn){const b=document.createElement('button');b.type='button';b.textContent=label;if(label==='Delete member')b.className='jdr120-delete';b.onclick=()=>action(fn,b,label);parent.append(b);}
 async function change(u,kind,delta,reason,status){const id=doc(collection(db,'memberPointsHistory',u,'records')).id;await runTransaction(db,async tx=>{const s=await tx.get(ref(u));if(kind==='redeem'){const [pending,voucher]=await Promise.all([tx.get(doc(db,'memberRedemptionRequests',u)),tx.get(doc(db,'memberRewardVouchers',u))]);if(pending.exists()&&pending.data().status==='pending')throw Error('Process the pending redemption request instead.');if(voucher.data()?.status==='active')throw Error('Use the member’s current voucher instead.');}const r=s.exists()?s.data():base;if(r.archived||r.deletionPending)throw Error('Member archived or pending deletion. Refresh first.');if(kind==='activate'&&s.exists())throw Error('Already activated.');if(kind!=='activate'&&!s.exists())throw Error('Activate membership first.');if(kind==='redeem'&&r.status!=='active')throw Error('Membership is not active.');const points=Number(r.points||0)+delta,lifetime=Number(r.lifetimePoints||0)+(delta>0?delta:0);if(!Number.isSafeInteger(points)||points<0||!Number.isSafeInteger(lifetime))throw Error('Invalid or insufficient points.');tx.set(ref(u),{...r,points,lifetimePoints:lifetime,rank:rank(lifetime),status:status||r.status,updatedAt:serverTimestamp()});tx.set(ledger(u,id),{kind,delta,reason,createdAt:serverTimestamp(),actor:ADMIN_UID});if(status){tx.set(doc(db,'customerSafety','member_'+u),{customerName:members.find(m=>m.uid===u).fullName,normalizedName:normalizeCustomerName(members.find(m=>m.uid===u).fullName),memberUid:u,status:status==='blacklisted'||status==='suspended'?'blacklisted':status==='warning'?'warning':'good',reason,updatedAt:serverTimestamp()},{merge:true});}});await load();}
 async function chooseRental(u,returnedOnly=false){
 const snap=await getDocs(collection(db,'psnRentals'));
 const rows=snap.docs.map(d=>({id:d.id,...d.data()})).filter(r=>!r.permanentSaleId&&(returnedOnly?r.memberUid===u&&r.status==='returned':!r.memberUid||r.memberUid===u));
 const dlg=document.createElement('dialog');dlg.className='jdr83-picker';
 const title=document.createElement('h3');title.textContent=returnedOnly?'Choose completed rental':'Choose rental to link';
 const search=document.createElement('input');search.placeholder='Search renter or game';const list=document.createElement('div');const cancel=document.createElement('button');cancel.textContent='Cancel';dlg.append(title,search,list,cancel);document.body.append(dlg);
 return new Promise(resolve=>{let chosen='';function draw(){list.replaceChildren();const q=search.value.toLowerCase();for(const r of rows.filter(r=>[r.renterName,psnGameTitle(r.gameId),r.id].join(' ').toLowerCase().includes(q))){const b=document.createElement('button');b.textContent=[r.renterName,psnGameTitle(r.gameId),r.slot,r.status,r.returnDate].join(' · ');b.onclick=()=>{chosen=r.id;dlg.close()};list.append(b);}if(!list.children.length)list.textContent='No matching rentals.';}search.oninput=draw;cancel.onclick=()=>dlg.close();dlg.addEventListener('close',()=>{dlg.remove();resolve(chosen)},{once:true});draw();dlg.showModal();});
 }
 async function link(u){const id=await chooseRental(u);if(!id)return;if(id.includes('/'))throw Error('Invalid rental ID.');const rr=doc(db,'psnRentals',id),s=await getDoc(rr);if(!s.exists())throw Error('Rental not found.');const r=s.data();if(!await jdrConfirm('Link '+r.renterName+' / '+psnGameTitle(r.gameId)+' to '+members.find(m=>m.uid===u).email+'? Verify identity first.'))return;await runTransaction(db,async tx=>{const [a,b]=await Promise.all([tx.get(rr),tx.get(ref(u))]);if(!a.exists()||!b.exists())throw Error('Rental or active profile missing.');const x=a.data();if(x.memberUid&&x.memberUid!==u)throw Error('Rental already linked to another member.');if(b.data().status!=='active')throw Error('Member is not active.');tx.update(rr,{memberUid:u});jdr85History(tx,u,id,x);});psnRentals=psnRentals.map(r=>r.id===id?{...r,memberUid:u}:r);}
 async function award(u){const id=await chooseRental(u,true);if(!id)return;if(!await jdrConfirm('Confirm return proof and eligible payments?'))return;const result=await jdr85Complete(id,false,u);await load();if(result)jdrNotice(result);}
 function render(){host.replaceChildren();const q=$('jdrMembersSearch').value.toLowerCase();jdr120Stats($('jdrMembersStats'),members,rewards);const rows=members.filter(m=>{const r=rewards.get(m.uid);return [m.uid,m.fullName,m.email].join(' ').toLowerCase().includes(q)&&(statusFilter.value==='all'?!r?.archived:statusFilter.value==='archived'?!!r?.archived:!r?.archived&&(r?.status||'pending')===statusFilter.value)&&(rankFilter.value==='all'||(r&&rank(Number(r.lifetimePoints||0))===rankFilter.value));}).sort((a,b)=>sortFilter.value==='points'?Number(rewards.get(b.uid)?.points||0)-Number(rewards.get(a.uid)?.points||0):sortFilter.value==='new'?(b.createdAt?.seconds||0)-(a.createdAt?.seconds||0):String(a.fullName||a.email||'').localeCompare(String(b.fullName||b.email||'')));const pages=Math.max(1,Math.ceil(rows.length/10));page=Math.min(page,pages-1);pager.replaceChildren();const nav=(label,step,disabled)=>{const b=document.createElement('button');b.type='button';b.textContent=label;b.disabled=disabled;b.onclick=()=>{page+=step;render();};pager.append(b);};nav('Previous',-1,page===0);psnLine(pager,'small',`Page ${page+1}/${pages} · ${rows.length} matching`);nav('Next',1,page>=pages-1);for(const m of rows.slice(page*10,page*10+10)){const r=rewards.get(m.uid),card=document.createElement('div');card.className='psn-entry';const memberHeading=psnLine(card,'strong',m.fullName||'Member');psnLine(card,'small',`${m.email} | ${m.uid}`);psnLine(card,'p',r?`${rank(Number(r.lifetimePoints||0))} • ${r.status} • ${r.points} points • ${r.lifetimePoints} lifetime • ${r.completedRentals||0} rewarded rentals`:'Pending activation');if(!r)button(card,'Activate',()=>change(m.uid,'activate',0,'Initial activation'));else if(r.deletionPending){button(card,'Recover interrupted deletion',async()=>{await jdr120RecoverDelete(m.uid);await load();});}else if(r.archived){button(card,'Restore member',async()=>{await jdr120Archive(m,false);await load();});}else{button(card,'Adjust points',async()=>{const v=await jdr902Form('Adjust reward points',`${m.fullName||'Member'} · ${r.points} available · ${r.lifetimePoints} lifetime`,[{key:'delta',label:'Points to add (+) or deduct (−)',type:'number'},{key:'reason',label:'Reason',type:'textarea'}],v=>{const n=Number(v.delta);if(!Number.isSafeInteger(n)||!n||!v.reason.trim()||Number(r.points)+n<0)throw Error('Enter valid points and a reason. Balance cannot be negative.');return {n,reason:v.reason.trim()};},'Review adjustment');if(!v)return;if(await jdrConfirm(`Adjust balance by ${v.n} points? Positive adjustments also increase lifetime points; deductions do not reduce lifetime points.`))await change(m.uid,'adjust',v.n,v.reason);});button(card,'Reward voucher',()=>jdr110AdminVoucher(m.uid));button(card,'Voucher history',()=>jdr114AdminHistory(m.uid));button(card,'Redeem discount',async()=>{const options=[100,200,400,800].filter(n=>n<=Number(r.points)).map(n=>({value:String(n),label:`${n} points — ₱${n/4} discount`}));if(r.status!=='active'||!options.length){jdrNotice('Active membership and at least 100 available points required.');return;}const v=await jdr902Form('Redeem rental discount',`${m.fullName||'Member'} · ${r.points} available points`,[{key:'points',label:'Choose discount',options,value:options[0].value}],v=>Number(v.points),'Review redemption');if(v===null)return;if(await jdrConfirm(`Apply ₱${v/4} discount manually to customer payment?`))await change(m.uid,'redeem',-v,'Discount ₱'+v/4);});button(card,'VIP benefits',()=>jdr87Vip(m.uid));button(card,'Record VIP promo claim',()=>jdr107Claim(m.uid,m.fullName||'Member'));button(card,'Link rental',()=>link(m.uid));button(card,'Credit completed rental',()=>award(m.uid));button(card,'Change status / violation',async()=>{const v=await jdr902Form('Membership status / violation',`${m.fullName||'Member'} · Current status: ${r.status}`,[{key:'status',label:'Membership status',options:['active','warning','suspended','blacklisted'].map(x=>({value:x,label:x[0].toUpperCase()+x.slice(1)})),value:r.status},{key:'reason',label:'Reason / incident',type:'textarea'}],v=>{if(!v.reason.trim())throw Error('Reason required.');return v;},'Review status');if(!v)return;if(await jdrConfirm('Set membership to '+v.status+'?'))await change(m.uid,'status',0,v.reason.trim(),v.status);});button(card,'Points / violation history',async()=>{const snap=await getDocs(query(collection(db,'memberPointsHistory',m.uid,'records'),orderBy('createdAt','desc'),limit(50)));jdr902History(card,snap.docs.map(d=>d.data()));});button(card,'Archive member',async()=>{await jdr120Archive(m,true);await load();});}button(card,'Delete member',async()=>{await jdr120Delete(m);await load();});const details=document.createElement('details');const summary=document.createElement('summary');summary.textContent='Manage member';summary.style.cssText='cursor:pointer;padding:10px 0;color:#b7dcff;font-weight:bold';details.append(summary);for(const b of [...card.querySelectorAll('button')])details.append(b);card.append(details);host.append(card);jdr109MemberProfile(card,m,memberHeading,details,r);}}

 const queueBox=document.createElement('details');queueBox.className='jdr120-queue';const queueSummary=psnLine(queueBox,'summary','Pending reward requests');const queue=document.createElement('div');queueBox.append(queue);host.before(queueBox);
 async function redemptionQueue84(){
 guard();queue.replaceChildren();
 const snap=await getDocs(query(collection(db,'memberRedemptionRequests'),where('status','==','pending')));
 queueSummary.textContent='Pending reward requests ('+snap.size+')';if(snap.empty)psnLine(queue,'p','No pending requests.');
 for(const d of snap.docs){const x=d.data(),u=d.id,card=document.createElement('div');card.className='psn-entry';queue.append(card);psnLine(card,'strong',members.find(m=>m.uid===u)?.fullName||u);psnLine(card,'p',`${x.points} points — ₱${x.points/4}`);
 for(const decision of ['approved','declined'])button(card,decision==='approved'?'Approve discount':'Decline request',async()=>{
 if(!await jdrConfirm(decision==='approved'?`Confirm ₱${x.points/4} discount for this member? Apply it to the agreed rental payment only once.`:'Decline this request without deducting points?'))return;
 await runTransaction(db,async tx=>{const rr=d.ref,lr=ledger(u,'request_'+x.requestId);const [s,b,l]=await Promise.all([tx.get(rr),tx.get(ref(u)),tx.get(lr)]);if(!s.exists()||s.data().status!=='pending'||s.data().requestId!==x.requestId||s.data().points!==x.points||l.exists())throw Error('Request already processed or changed. Refresh.');if(![100,200,400,800].includes(x.points))throw Error('Invalid request.');if(decision==='approved'){const v=b.data();if(!v||v.status!=='active'||!Number.isSafeInteger(v.points)||v.points<x.points)throw Error('Insufficient points or inactive membership.');tx.update(ref(u),{points:v.points-x.points,updatedAt:serverTimestamp()});tx.set(lr,{kind:'redeem',delta:-x.points,reason:'Approved discount ₱'+x.points/4,requestId:x.requestId,createdAt:serverTimestamp(),actor:ADMIN_UID});}tx.update(rr,{status:decision,decidedAt:serverTimestamp(),actor:ADMIN_UID});});await load();
 });}
 }
 $('openMembersPanel').onclick=()=>{openModal('jdrMembersModal');action(load);};$('closeMembersPanel').onclick=()=>closeModal('jdrMembersModal');$('jdrMembersRefresh').onclick=()=>action(load);$('jdrMembersSearch').oninput=()=>{page=0;render();};
}
// V8.5 — optional verified member assignment and idempotent rewards.
function jdr85History(tx,u,id,r){tx.set(doc(db,'memberRentalHistory',u,'records',id),{rentalId:id,gameName:psnGameTitle(r.gameId),slot:r.slot,startDate:r.startDate||'',returnDate:r.returnDate||'',startAt:r.startAt||null,returnAt:r.returnAt||null,status:r.status,...(r.actualReturnedAt?{actualReturnedAt:r.actualReturnedAt,latePenaltyHours:r.latePenaltyHours??null,latePenaltyPoints:r.latePenaltyPoints??0,latePenaltyDecision:r.latePenaltyDecision||''}:{}),...(Number.isFinite(r.estimatePaid)?{estimatePaid:r.estimatePaid}:{}),updatedAt:serverTimestamp()});}
// V9.0: reject stale rental snapshots, including concurrent paid extensions.
function jdr90RentalFingerprint(r){return JSON.stringify([r.status,r.memberUid||'',r.accountId,r.gameId,r.slot,r.renterName,r.startDate,r.returnDate,r.startAt||null,r.returnAt||null,r.initialPaymentId||'',r.lastPaidExtensionId||'',r.estimatePaid??null,r.latePenaltyPolicy||null,r.updatedAt?.seconds??null,r.updatedAt?.nanoseconds??null]);}

/* V10.12 — reviewed return time in PHT; no timers, no Firebase reads here. */
function jdr120LateHours(r,actualMs){
 const due=jdr109bExact(r.returnAt);
 if(due===null||jdr109bDay(due)!==r.returnDate||!Number.isFinite(actualMs))return null;
 return Math.max(0,Math.floor((actualMs-due)/3600000));
}
function jdr120ReturnReview(r){
 const now=Date.now(), parts=Object.fromEntries(new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Manila',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(now).map(p=>[p.type,p.value]));
 const initial=parts.year+'-'+parts.month+'-'+parts.day+'T'+parts.hour+':'+parts.minute;
 const known=jdr120LateHours(r,now)!==null, eligible=!!r.memberUid&&known;
 const legacy=r.latePenaltyPolicy!=='hourly10-v1';
 return new Promise(resolve=>{
  const d=document.createElement('dialog');d.className='jdr120-return-dialog';let result=null;
  const add=(tag,t,parent=d)=>{const e=document.createElement(tag);e.textContent=t;parent.append(e);return e;};
  add('small','JDIGITALS • VERIFIED RETURN');add('h2','Confirm game return');
  add('p',(r.renterName||'Renter')+' · '+psnGameTitle(r.gameId));
  add('p','Expected return: '+(known?jdr109bLabel(r.returnAt):(r.returnDate||'Not recorded')+' · Exact time unavailable'));
  const label=add('label','Actual verified return (PHT)');const input=add('input','',label);input.type='datetime-local';input.value=initial;input.max=initial;input.required=true;
  const preview=add('div','');preview.className='jdr120-penalty-preview';
  const policy=add('p',!r.memberUid?'Guest rental: no member points.':!known?'No reliable exact expiry. No automatic deduction; review manually if needed.':legacy?'Existing rental: apply only if the hourly policy was agreed before this rental. Default is no deduction.':'10 points per completed hour of unapproved delay.');
  const wrap=add('label','');wrap.className='jdr120-check';const waive=add('input','',wrap);waive.type='checkbox';waive.checked=legacy||!eligible;waive.disabled=!eligible;wrap.append(document.createTextNode(legacy?' No deduction / policy not agreed (uncheck only if previously agreed)':' Waive penalty — approved delay or valid reason'));
  const rl=add('label','Reason (customer-visible; required for a waived late penalty)');const reason=add('textarea','',rl);reason.maxLength=300;reason.placeholder='Approved extension, emergency, verified return time, etc.';
  const error=add('p','');error.setAttribute('role','alert');error.className='jdr120-error';
  const bar=add('div','');bar.className='jdr120-actions';const cancel=add('button','Cancel',bar),ok=add('button','Confirm Return & Update Points',bar);cancel.type=ok.type='button';cancel.onclick=()=>d.close();
  function actual(){const v=input.value;if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v))return NaN;return Date.parse(v+':00+08:00');}
  function refresh(){const ms=actual(),h=jdr120LateHours(r,ms);preview.textContent=!eligible||h===null?'Automatic penalty: 0 points':h+' completed late hour(s) · '+(waive.checked?'Waived — 0 points':'Calculated deduction: −'+(h*10)+' points')+'\nDeduction is capped at available points before new rental rewards. No debt.';}
  input.oninput=waive.onchange=refresh;refresh();
  ok.onclick=()=>{try{const ms=actual(),start=jdr109bExact(r.startAt);if(!Number.isFinite(ms)||ms>Date.now()||(start!==null&&ms<start))throw Error('Enter the actual return time, not before the rental start or in the future.');const h=jdr120LateHours(r,ms);const waived=!eligible||waive.checked;if(eligible&&h>0&&waived&&!reason.value.trim())throw Error('Enter the reason for waiving this late penalty.');result={actualMs:ms,waived,reason:reason.value.trim(),policyAgreed:eligible&&!waive.checked};d.close();}catch(e){error.textContent=e.message;}};
  d.addEventListener('close',()=>{d.remove();resolve(result);},{once:true});document.body.append(d);d.showModal();
 });
}

async function jdr85Complete(id,markReturned,expectedUid,expectedFingerprint,decision){
 if(auth.currentUser?.uid!==ADMIN_UID)throw Error('Admin only');
 const rr=doc(db,'psnRentals',id);
 const initial=await getDoc(rr);if(!initial.exists())throw Error('Rental missing');
 const baseline=initial.data(),uid=baseline.memberUid;if(baseline.permanentSaleId)throw Error('Converted rental: no automatic return rewards.');
 if(expectedFingerprint&&jdr90RentalFingerprint(baseline)!==expectedFingerprint)throw Error("Rental changed. Refresh before confirming return.");
 const payments=uid?await getDocs(query(collection(db,'adminFinanceTransactions'),where('rentalId','==',id))):null;
 return runTransaction(db,async tx=>{
 const snap=await tx.get(rr);if(!snap.exists())throw Error('Rental missing');const r=snap.data();
 if(jdr90RentalFingerprint(r)!==jdr90RentalFingerprint(baseline))throw Error('Rental or payment changed during confirmation. Refresh and retry.');
 if(r.memberUid!==uid||(expectedUid&&uid!==expectedUid))throw Error('Member link changed. Refresh and retry.');
 if(r.status!=='returned'&&(!markReturned||r.status!=='rented'))throw Error('Requires confirmed return.');
 const isNewReturn=markReturned&&r.status==='rented';
 if(isNewReturn&&(!decision||!Number.isFinite(decision.actualMs)))throw Error('Review the actual return time first.');
 let message='Return saved.', returnPatch={};
 if(isNewReturn){
  const hours=jdr120LateHours(r,decision.actualMs), start=jdr109bExact(r.startAt);
  if(decision.actualMs>Date.now()||(start!==null&&decision.actualMs<start))throw Error('Invalid verified return time.');
  returnPatch={actualReturnedAt:new Date(decision.actualMs).toISOString(),latePenaltyHours:hours,latePenaltyPoints:0,latePenaltyDecision:!uid?'guest':hours===null?'manual-review':decision.waived?'waived':'assessed'};
 }
 if(uid){
 const mr=doc(db,'memberRewards',uid),lr=doc(db,'memberPointsHistory',uid,'records','rental_'+id);
 const [m,l,...ps]=await Promise.all([tx.get(mr),tx.get(lr),...payments.docs.map(p=>tx.get(p.ref))]);
 const valid=ps.filter(p=>p.exists()&&p.data().type==='income'&&p.data().rentalId===id&&['New rental','Rental extension'].includes(p.data().category)&&Number.isFinite(Number(p.data().amount))&&Number(p.data().amount)>0);
 const base=valid.filter(p=>p.data().category==='New rental');
 const paid=valid.reduce((a,p)=>a+Math.round(Number(p.data().amount)*100),0)/100;
 const x=m.data();let delta=0,penalty=0,award=false;
 if(l.exists())message='Rental already rewarded. No duplicate points.';
 else if(r.rewardBlockedAtReturn||!m.exists()||x.status!=='active'){message='Rewards skipped: membership not active at return or currently restricted.';if(isNewReturn)returnPatch.rewardBlockedAtReturn=true;}
 else if(base.length!==1||!Number.isFinite(paid)||paid<=0||(r.initialPaymentId&&base[0].id!==r.initialPaymentId)||(r.lastPaidExtensionId&&!valid.some(p=>p.id===r.lastPaidExtensionId))||(Number.isFinite(r.estimatePaid)&&Math.round(r.estimatePaid*100)!==Math.round(paid*100)))message='Return saved; rewards skipped: confirmed payment records incomplete. Review and use Credit completed rental.';
 else {const life=Number(x.lifetimePoints||0),mult=life>=10000?2:life>=5000?1.5:life>=2500?1.25:life>=1000?1.1:1;delta=Math.floor(Math.floor(paid/10)*mult+1e-9);award=true;message=`Rental completed: +${delta} reward points.`;}
 if(isNewReturn&&returnPatch.latePenaltyHours!==null&&returnPatch.latePenaltyHours>0){
  const assessed=returnPatch.latePenaltyHours*10;
  if(!decision.waived&&decision.policyAgreed&&m.exists())penalty=Math.min(Number(x.points||0),assessed);
  if(!m.exists())returnPatch.latePenaltyDecision='no-member-balance';
  returnPatch.latePenaltyPoints=penalty;
  // Deterministic record ID + rented-to-returned transition: retries cannot deduct twice.
  tx.set(doc(db,'memberPointsHistory',uid,'records','late_'+id),{kind:decision.waived?'late_waived':'late_penalty',rentalId:id,delta:-penalty,reason:decision.waived?(decision.reason||'No deduction approved'):(returnPatch.latePenaltyHours+' completed late hour(s) × 10 points; capped at available balance'),createdAt:serverTimestamp(),actor:ADMIN_UID});
  message+=' Late return: '+returnPatch.latePenaltyHours+' hour(s); '+(decision.waived?'penalty waived.':'−'+penalty+' points deducted.');
 }
 if(m.exists()&&(award||penalty>0)){
  const life=Number(x.lifetimePoints||0),balance=Number(x.points||0),next=life+delta,available=balance-penalty+delta;
  if(!Number.isSafeInteger(next)||!Number.isSafeInteger(available)||!Number.isSafeInteger(penalty)||balance<0||life<0||available<0)throw Error('Invalid member points.');
  const patch={points:available,updatedAt:serverTimestamp()};
  if(award){Object.assign(patch,{lifetimePoints:next,rank:next>=10000?'Legendary Gamer':next>=5000?'Platinum Gamer':next>=2500?'Gold Gamer':next>=1000?'Silver Gamer':'Bronze Gamer',completedRentals:Number(x.completedRentals||0)+1});tx.set(lr,{kind:'rental',rentalId:id,paid,delta,createdAt:serverTimestamp(),actor:ADMIN_UID});}
  tx.update(mr,patch);message+=' Available balance: '+available+' points.';
 }
 jdr85History(tx,uid,id,{...r,...returnPatch,status:'returned'});
 }
 if(isNewReturn)tx.update(rr,{...returnPatch,status:'returned',updatedAt:serverTimestamp()});
 return message;
 });
}
(function(){const input=$('psnRenterName');const wrap=document.createElement('div');wrap.style.cssText='margin:12px 0';const label=document.createElement('label');label.textContent='Member (optional — verify identity)';const select=document.createElement('select');select.id='jdr85Member';select.add(new Option('Guest / no member',''));const load=document.createElement('button');load.type='button';load.textContent='Load active members';wrap.append(label,select,load);input.parentElement.after(wrap);load.onclick=async()=>{load.disabled=true;try{if(auth.currentUser?.uid!==ADMIN_UID)throw Error('Admin only');const [a,b]=await Promise.all([getDocs(collection(db,'members')),getDocs(collection(db,'memberRewards'))]);const active=new Set(b.docs.filter(d=>d.data().status==='active').map(d=>d.id));select.replaceChildren(new Option('Guest / no member',''));for(const d of a.docs.filter(d=>active.has(d.id)))select.add(new Option(`${d.data().fullName||'Member'} — ${d.data().email||d.id}`,d.id));}catch(e){jdrNotice(e.message);}finally{load.disabled=false;}};let last='';document.addEventListener('click',()=>setTimeout(()=>{const id=$('psnRentalEditId').value;wrap.hidden=!!id;if(id!==last){select.value='';last=id;}},0));$('psnRentalForm').addEventListener('reset',()=>{select.value='';});})();

async function jdr87Vip(uid){
 const period=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila',year:'numeric',month:'2-digit'}).formatToParts(new Date());
 const year=period.find(x=>x.type==='year').value,month=period.find(x=>x.type==='month').value;
 const rr=doc(db,'memberRewards',uid);
 const [rs,bs,ss]=await Promise.all([getDoc(rr),getDoc(doc(db,'memberVouchers',uid,'records','birthday_'+year)),getDoc(doc(db,'memberVouchers',uid,'records','bonus_'+year+'_'+month))]);
 const r=rs.data(),v=bs.data(),used=Number(ss.data()?.used||0),n=Number(r?.lifetimePoints||0),tier=n>=10000?4:n>=5000?3:n>=2500?2:n>=1000?1:0,max=tier===4?2:tier===3?1:0,active=r?.status==='active';
 const canSwap=active&&used<max&&(ss.data()?.references||[]).length<=(ss.data()?.swapIds||[]).length;
 const monthKey=dt=>{const parts=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila',year:'numeric',month:'2-digit'}).formatToParts(dt);return parts.find(x=>x.type==='year').value+'-'+parts.find(x=>x.type==='month').value;};
 const result=await new Promise(resolve=>{
 const d=document.createElement('dialog');d.style.cssText='box-sizing:border-box;width:min(520px,94vw);max-height:85vh;overflow:auto;background:linear-gradient(150deg,#142b47,#0a1526);color:#edf6ff;border:1px solid #39638c;border-radius:18px;padding:22px;z-index:2147483647;color-scheme:dark';
 const line=(tag,t,parent=d)=>{const e=document.createElement(tag);e.textContent=t;parent.append(e);return e;};
 const field=e=>{e.style.cssText='box-sizing:border-box;display:block;width:100%;margin:6px 0 12px;padding:11px;border:1px solid #39638c;border-radius:9px;background:#08172b;color:#edf6ff;font:inherit';return e;};
 const button=(label,parent=d)=>{const e=line('button',label,parent);e.type='button';e.style.cssText='box-sizing:border-box;display:block;width:100%;margin:8px 0;padding:11px;border-radius:9px;background:#153657;color:white;border:1px solid #49749c;font:inherit';return e;};
 const section=()=>{const e=line('section','');e.style.cssText='padding:14px;margin:12px 0;border:1px solid #294b70;border-radius:12px;background:#102039';return e;};
 const title=line('h2','VIP Benefits Management · V9.0.4');title.style.cssText='font-size:20px;margin:0 0 8px';line('p',['Bronze','Silver','Gold','Platinum','Legendary'][tier]+' Gamer · '+(r?.status||'inactive')+' · '+n+' lifetime points');
 const noteLabel=line('label','Verification / approval note');noteLabel.htmlFor='jdr901Note';const note=field(line('textarea',''));note.id='jdr901Note';note.placeholder='No sensitive ID details';note.rows=2;note.disabled=!active;
 const birthdayBox=section();line('strong','Birthday reward',birthdayBox);line('p','Birthday voucher: '+(tier?'₱'+[0,25,50,75,100][tier]:'Unlocks at Silver')+' · '+(v?.status||'Not issued'),birthdayBox);
 const dateLabel=line('label','Verified birthday (month and day)',birthdayBox);dateLabel.htmlFor='jdr903Month';
 const dateRow=line('div','',birthdayBox);dateRow.style.cssText='display:grid;grid-template-columns:2fr 1fr;gap:10px';
 const birthMonth=field(line('select','',dateRow));birthMonth.id='jdr903Month';birthMonth.setAttribute('aria-label','Birthday month');birthMonth.add(new Option('Month',''));
 const birthDay=field(line('select','',dateRow));birthDay.setAttribute('aria-label','Birthday day');
 for(let i=1;i<=12;i++)birthMonth.add(new Option(new Intl.DateTimeFormat('en-US',{month:'long',timeZone:'UTC'}).format(new Date(Date.UTC(2000,i-1,1))),String(i).padStart(2,'0')));
 const fillDays=()=>{const old=birthDay.value;birthDay.replaceChildren(new Option('Day',''));const m=Number(birthMonth.value);if(m)for(let i=1;i<=new Date(2000,m,0).getDate();i++)birthDay.add(new Option(String(i),String(i).padStart(2,'0')));birthDay.value=old; if(!birthDay.value)birthDay.value='';};
 birthMonth.value=r?.verifiedBirthday?.slice(0,2)||month;fillDays();if(r?.verifiedBirthday)birthDay.value=r.verifiedBirthday.slice(3);
 birthMonth.disabled=birthDay.disabled=!active||bs.exists()||!!r?.verifiedBirthday;
 const birthdayValue=()=>birthMonth.value&&birthDay.value?birthMonth.value+'-'+birthDay.value:'';
 const birthdayHint=line('p','',birthdayBox);birthdayHint.style.cssText='font-size:12px;margin:0 0 8px;color:#aac6e0';
 const paintBirthday=()=>{birthdayHint.textContent=!birthdayValue()?'Select the verified month and day. No birth year required.':birthMonth.value===month?'Birthday month eligible (Philippine time).':'Birthday rewards can only be issued during the birthday month.';};
 birthMonth.onchange=()=>{fillDays();paintBirthday();};birthDay.onchange=paintBirthday;paintBirthday();
 if(r?.verifiedBirthday)line('p','Verified birthday (MM-DD): '+r.verifiedBirthday,birthdayBox);
 const swapBox=section();line('strong','Monthly bonus swaps',swapBox);line('p',used+' / '+max+' · '+(max?'Remaining: '+Math.max(0,max-used):'Unlocks at Platinum'),swapBox);
 const swapLabel=line('label','Completed game swap',swapBox);swapLabel.htmlFor='jdr901Swap';const swapId=field(line('select','',swapBox));swapId.id='jdr901Swap';swapId.add(new Option(canSwap?'Load eligible swaps first':'Not available',''));swapId.disabled=true;
 const load=button('Load eligible swaps',swapBox);load.disabled=!canSwap;const hint=line('p',canSwap?'Only this month’s unrecorded member swaps are listed. Admin approval is still required.':'Unavailable or monthly limit reached. Legacy records may require reconciliation.',swapBox);hint.style.cssText='font-size:12px;color:#aac6e0';
 const msg=line('p','');msg.setAttribute('role','status');msg.style.color='#ffcf8b';let closed=false;const finish=x=>{closed=true;d.close();d.remove();resolve(x);};
 const add=(label,choice,enabled,parent)=>{const b=button(label,parent);b.disabled=!enabled;b.onclick=()=>{if(choice==='saveBirthday'&&!birthdayValue()){msg.textContent='Choose month and day.';return;}if(choice==='birthday'&&(!birthdayValue()||birthMonth.value!==month)){msg.textContent='Choose a verified birthday in the current month.';return;}if(!note.value.trim()){msg.textContent='Enter a reference or verification note.';return;}if(choice==='swap'&&!/^[A-Za-z0-9_-]{1,150}$/.test(swapId.value)){msg.textContent='Select a completed game swap.';return;}finish({choice,birthday:birthdayValue(),reason:note.value.trim(),swapId:swapId.value});};return b;};
 add('Save Verified Birthday','saveBirthday',active&&!bs.exists()&&!r?.verifiedBirthday,birthdayBox);
 add('Issue Birthday Voucher','birthday',active&&tier>0&&!bs.exists()&&(!r?.verifiedBirthday||r.verifiedBirthday.slice(0,2)===month),birthdayBox);add('Redeem Voucher','redeem',active&&v?.kind==='birthday'&&v?.status==='issued',birthdayBox);
 const record=add('Record Completed Bonus Swap','swap',false,swapBox);swapId.onchange=()=>{record.disabled=!canSwap||!swapId.value;};
 load.onclick=async()=>{load.disabled=true;record.disabled=true;swapId.disabled=true;swapId.replaceChildren(new Option('Loading…',''));try{if(auth.currentUser?.uid!==ADMIN_UID)throw Error('Admin only');const snap=await getDocs(query(collection(db,'psnRentalHistory'),where('memberUid','==',uid)));const usedIds=new Set(ss.data()?.swapIds||[]);const candidates=snap.docs.filter(x=>{const h=x.data(),dt=h.createdAt?.toDate?.();return h.action==='Game Swap'&&h.rentalId&&dt&&monthKey(dt)===year+'-'+month&&!usedIds.has(x.id);});const rentals=new Map();for(const x of candidates){const id=x.data().rentalId;if(!rentals.has(id))rentals.set(id,await getDoc(doc(db,'psnRentals',id)));}if(closed)return;const eligible=candidates.filter(x=>rentals.get(x.data().rentalId)?.data()?.memberUid===uid).sort((a,b)=>b.data().createdAt.toMillis()-a.data().createdAt.toMillis());swapId.replaceChildren(new Option(eligible.length?'Select completed swap':'No eligible swaps found',''));for(const x of eligible){const h=x.data();swapId.add(new Option(h.createdAt.toDate().toLocaleDateString('en-PH',{timeZone:'Asia/Manila'})+' · '+(h.details||h.gameName||'Game Swap')+' · '+x.id.slice(-6),x.id));}swapId.disabled=!eligible.length;hint.textContent=eligible.length+' eligible completed swap(s). Select only an approved bonus swap.';}catch(e){if(!closed){swapId.replaceChildren(new Option('Unable to load swaps',''));hint.textContent='Unable to load swaps: '+e.message;}}finally{if(!closed)load.disabled=!canSwap;}};
 const cancel=button('Close');cancel.onclick=()=>finish(null);d.addEventListener('cancel',e=>{e.preventDefault();finish(null);});document.body.append(d);d.showModal();
 });if(!result)return;const {choice,birthday,reason,swapId}=result;
 if(choice==='saveBirthday'){
  if(auth.currentUser?.uid!==ADMIN_UID)throw Error('Admin only.');
  const [bm,bd]=birthday.split('-').map(Number);if(!/^\d{2}-\d{2}$/.test(birthday)||bm<1||bm>12||bd<1||bd>new Date(2000,bm,0).getDate()||!reason)throw Error('Valid birthday and verification note required.');
  if(!await jdrConfirm('Save verified birthday '+birthday+'? This does not issue a voucher.'))return;
  await runTransaction(db,async tx=>{const [fresh,voucher]=await Promise.all([tx.get(rr),tx.get(doc(db,'memberVouchers',uid,'records','birthday_'+year))]);if(!fresh.exists()||fresh.data().status!=='active'||fresh.data().verifiedBirthday||voucher.exists())throw Error('Birthday already verified or membership unavailable.');tx.update(rr,{verifiedBirthday:birthday,birthdayVerifiedAt:serverTimestamp()});});
  jdrNotice('Verified birthday saved. No voucher issued.');return;
 }
 if(choice==='birthday'&&(!birthday||!/^\d{2}-\d{2}$/.test(birthday)||birthday.slice(0,2)!==month||Number(birthday.slice(3))<1||Number(birthday.slice(3))>new Date(2000,Number(month),0).getDate()))throw Error('Enter a verified birthday in the current Philippine calendar month.');
 if(!await jdrConfirm(choice==='birthday'?'Issue ₱'+[0,25,50,75,100][tier]+' birthday voucher for verified birthday '+birthday+'? Only one voucher per calendar year.':choice==='redeem'?'Confirm redemption? Apply the discount only once.':'Record this already completed approved bonus swap?'))return;
 const vr=doc(db,'memberVouchers',uid,'records',choice==='swap'?'bonus_'+year+'_'+month:'birthday_'+year);
 await runTransaction(db,async tx=>{if(monthKey(new Date())!==year+'-'+month)throw Error('Calendar month changed. Reopen VIP benefits.');const [rs,vs]=await Promise.all([tx.get(rr),tx.get(vr)]);const r=rs.data(),v=vs.data();
 let swapRecord;if(choice==='swap'){const hs=await tx.get(doc(db,'psnRentalHistory',swapId));swapRecord=hs.data();if(!swapRecord||swapRecord.action!=='Game Swap'||!swapRecord.rentalId)throw Error('Completed Game Swap record not found.');const rental=await tx.get(doc(db,'psnRentals',swapRecord.rentalId));if(!rental.exists()||rental.data().memberUid!==uid||swapRecord.memberUid!==uid)throw Error('Swap must have been completed for this member.');const dt=swapRecord.createdAt?.toDate?.();if(!dt||monthKey(dt)!==year+'-'+month)throw Error('Swap must be from this Philippine calendar month.');}
if(r?.status!=='active')throw Error('Active membership required.');const n=Number(r.lifetimePoints||0),tier=n>=10000?4:n>=5000?3:n>=2500?2:n>=1000?1:0;
 if(choice==='birthday'){if(!tier||vs.exists())throw Error('Not eligible or birthday voucher already issued this year.');if(r.verifiedBirthday&&r.verifiedBirthday!==birthday)throw Error('Birthday differs from verified record.');if(!r.verifiedBirthday)tx.update(rr,{verifiedBirthday:birthday,birthdayVerifiedAt:serverTimestamp()});tx.set(vr,{kind:'birthday',year,amount:[0,25,50,75,100][tier],status:'issued',reason,createdAt:serverTimestamp()});}
 else if(choice==='redeem'){if(v?.status!=='issued'||v.kind!=='birthday')throw Error('No unused birthday voucher this year.');tx.update(vr,{status:'redeemed',redeemedAt:serverTimestamp(),redemptionNote:reason});}
 else{const max=tier===4?2:tier===3?1:0,used=Number(v?.used||0);if(used>=max)throw Error('Monthly bonus swap limit reached or not eligible.');if((v?.swapIds||[]).includes(swapId))throw Error('This completed swap is already recorded.');if((v?.references||[]).length>(v?.swapIds||[]).length)throw Error('Legacy bonus swap records require manual reconciliation before further claims this month.');tx.set(vr,{kind:'bonusSwap',year,month,used:used+1,references:[...(v?.references||[]),reason],swapIds:[...(v?.swapIds||[]),swapId],updatedAt:serverTimestamp()});}
 });jdrNotice(choice==='birthday'?'Birthday voucher issued successfully!':choice==='redeem'?'Birthday voucher redeemed successfully.':'Bonus swap recorded successfully.');
}
// V8.8 member notification center

function jdr88Center(host,scope,fetchItems){
 const root=document.createElement('section');root.className='jdr881-panel';root.style.cssText='box-sizing:border-box;width:100%;background:linear-gradient(150deg,#10243d,#091525);color:#e7f2ff;border:1px solid #315b83;border-radius:18px;padding:16px;margin:10px 0;text-align:left;box-shadow:0 12px 30px #0005;';root.hidden=true;
 const make=(tag,t,parent=root)=>{const n=document.createElement(tag);n.textContent=t;parent.append(n);return n;};
 const bell=make('button','🔔 Member notifications',host);bell.type='button';bell.style.cssText='background:#12365b;color:white;border:1px solid #4988bd;border-radius:10px;padding:10px;margin:5px;';host.append(root);
 const heading=make('h3','Notifications · V8.8.2');heading.style.cssText='font-size:19px;margin:0 0 6px;color:#f1f7ff';const note=make('p','Open or refresh to check recent activity. Read status is saved on this browser.');const refresh=make('button','Refresh'),all=make('button','Mark all as read'),close=make('button','Close');for(const b of [refresh,all,close]){b.type='button';b.style.cssText='background:#173b60;color:white;border:1px solid #497ba8;border-radius:8px;padding:8px;margin:3px;';}note.style.cssText='font-size:12px;color:#a8c4e0;margin:8px 0 12px';const list=make('div','');list.style.cssText='max-height: min(42vh,420px);overflow:auto;overscroll-behavior:contain;margin-top:10px';let items=[],owner='',serial=0,loaded=false;
 const key=()=> 'jdr88-seen-'+owner;const seen=()=>{try{return new Set(JSON.parse(localStorage.getItem(key())||'[]'));}catch{return new Set();}};let fallback=new Set();
 function save(ids){const s=new Set([...seen(),...fallback,...ids]);fallback=s;try{localStorage.setItem(key(),JSON.stringify([...s].slice(-1000)));}catch{}paint();}
 function paint(){const s=new Set([...seen(),...fallback]);const unread=items.filter(x=>!s.has(x.id)).length;bell.textContent='🔔 Member notifications'+(loaded?' ('+unread+')':'');bell.setAttribute('aria-expanded',String(!root.hidden));list.replaceChildren();if(!items.length)make('p','No recent notifications.',list);for(const x of items){const read=s.has(x.id),due=x.title.startsWith('Rental due')||x.title==='Rental overdue';const card=make('div','',list);card.style.cssText='display:flex;gap:10px;align-items:flex-start;padding:12px;margin:7px 0;border:1px solid '+(read?'#29445e':'#407eae')+';border-radius:13px;background:'+(read?'#101e30':'#143451');const symbol=due?'⏰':/declined/.test(x.title)?'✕':/rank/.test(x.title.toLowerCase())?'🏆':/member registered/i.test(x.title)?'👤':'🎁';const icon=make('span',symbol,card);icon.style.cssText='flex:0 0 34px;height:34px;display:grid;place-items:center;border-radius:10px;background:#234765;color:#a9d9ff;font-size:18px';const body=make('div','',card);body.style.cssText='flex:1;min-width:0;overflow-wrap:anywhere';const title=make('strong',(read?'':'● ')+x.title,body);title.style.cssText='font-size:14px;color:#f0f7ff';const detail=make('p',x.detail,body);detail.style.cssText='font-size:13px;color:#c5d8ec;margin:5px 0';if(x.time){const date=make('small',(due?'Rental record updated: ':'')+new Date(x.time).toLocaleString('en-PH',{timeZone:'Asia/Manila',month:'short',day:'numeric',year:'numeric',hour:'numeric',minute:'2-digit'})+' PHT',body);date.style.cssText='display:block;color:#a1b9d2;font-size:11px';}if(!read){const b=make('button','✓ Mark as read',body);b.type='button';b.style.cssText='display:inline-block;background:#102b48;color:#a8d9ff;border:1px solid #4279a5;border-radius:8px;padding:7px 10px;margin:8px 0 0;font-size:12px;cursor:pointer';b.onclick=()=>save([x.id]);}}}
 function reset(){serial++;items=[];owner='';fallback=new Set();loaded=false;root.hidden=true;bell.textContent='🔔 Member notifications';list.replaceChildren();note.textContent='Open or refresh to check recent activity.';refresh.disabled=false;}
 async function load(){const uid=scope();if(!uid){reset();return;}if(owner!==uid){items=[];fallback=new Set();owner=uid;loaded=false;}const v=++serial;refresh.disabled=true;note.textContent='Checking recent activity…';try{const result=await fetchItems(uid);if(v!==serial||scope()!==uid)return;items=[...new Map(result.items.map(x=>[x.id,x])).values()].sort((a,b)=>b.time-a.time);loaded=true;paint();note.textContent=(result.errors.length?'Some sources unavailable: '+result.errors.join(', ')+'. ':'')+'Recent records only · read status on this browser.';}catch(e){if(v===serial)note.textContent='Unable to refresh. Try again.';}finally{if(v===serial)refresh.disabled=false;}}
 bell.onclick=()=>{root.hidden=!root.hidden;bell.setAttribute('aria-expanded',String(!root.hidden));if(!root.hidden&&(!loaded||owner!==scope()))load();};refresh.onclick=load;all.onclick=()=>save(items.map(x=>x.id));close.onclick=()=>{root.hidden=true;bell.setAttribute('aria-expanded','false');bell.focus();};return {reset,bell};
}
function jdr88Time(v){return v?.toMillis?.()||0;}
function jdr88Due(r){if(r.status!=='rented'||!/^\d{4}-\d{2}-\d{2}$/.test(r.returnDate||''))return null;const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());const days=(Date.parse(r.returnDate)-Date.parse(today))/86400000;return days<=1?(days<0?'Rental overdue':days===0?'Rental due today':'Rental due tomorrow'):null;}
function jdr88Rank(n){return n>=10000?4:n>=5000?3:n>=2500?2:n>=1000?1:0;}
function jdr88RankNotice(uid,r,items){if(!r)return;const k='jdr88-rank-'+uid;const tier=jdr88Rank(Number(r.lifetimePoints||0));try{const raw=localStorage.getItem(k);let state=raw?JSON.parse(raw):{tier};if(tier>state.tier)state={tier,event:{id:'rank:'+tier,title:'Rank upgraded',detail:['Bronze','Silver','Gold','Platinum','Legendary'][tier]+' Gamer benefits unlocked.',time:jdr88Time(r.updatedAt)||Date.now()}};else if(tier<state.tier)state={tier};localStorage.setItem(k,JSON.stringify(state));if(state.event)items.push(state.event);}catch{}}

(function(){const host=document.createElement('div');host.style.cssText='display:inline-block;vertical-align:middle;max-width:100%;text-align:right;';const dock=document.getElementById('jdrNotifyDock'),waiting=document.getElementById('jdrNotifyButton');if(dock&&waiting){dock.insertBefore(host,waiting);}else{host.style.cssText='position:fixed;top:90px;right:16px;z-index:9000;max-width:calc(100vw - 32px)';document.body.append(host);}host.hidden=true;
 const center=jdr88Center(host,()=>auth.currentUser?.uid===ADMIN_UID?ADMIN_UID:'',async uid=>{
 const items=[],errors=[];const add=(id,title,detail,time=0)=>items.push({id,title,detail,time});
 const jobs=[['members',getDocs(query(collection(db,'members'),orderBy('createdAt','desc'),limit(20)))],['requests',getDocs(query(collection(db,'memberRedemptionRequests'),where('status','==','pending'),limit(50)))],['ranks',getDocs(query(collection(db,'memberRewards'),orderBy('updatedAt','desc'),limit(20)))]];
 const results=await Promise.allSettled(jobs.map(x=>x[1]));if(auth.currentUser?.uid!==uid)return {items,errors};const names=new Map();results.forEach((res,i)=>{const kind=jobs[i][0];if(res.status==='rejected'){errors.push(kind);return;}for(const d of res.value.docs){const r=d.data();if(kind==='members'){names.set(d.id,r.fullName||r.email||d.id);add('member:'+d.id,'Member registered',r.fullName||r.email||d.id,jdr88Time(r.createdAt));}if(kind==='requests')add('request:'+d.id+':'+r.requestId,'Pending reward request',(names.get(d.id)||d.id)+' · ₱'+Number(r.points||0)/4,jdr88Time(r.createdAt));if(kind==='ranks'){const temp=[];jdr88RankNotice('admin-'+d.id,r,temp);for(const x of temp)add('rank:'+d.id+':'+x.id,'Member rank upgraded',(names.get(d.id)||d.id)+' · '+x.detail,x.time);}}});for(const r of psnRentals){const due=jdr88Due(r);if(due)add('due:'+r.id+':'+r.returnDate+':'+due,due,(r.renterName||'Renter')+' · '+psnGameTitle(r.gameId)+' · '+r.returnDate,jdr88Time(r.updatedAt));}return {items,errors};
 });const panel=host.querySelector('.jdr881-panel');panel.style.position='absolute';panel.style.right='0';panel.style.top='100%';panel.style.width='min(440px,calc(100vw - 40px))';panel.style.zIndex='60';
 // V8.8.2: raise the entire dock stacking context above sticky navigation.
 if(dock&&waiting){dock.style.zIndex='60';}
 panel.style.maxWidth='calc(100vw - 40px)';
 panel.style.maxHeight='min(70vh, 560px)';panel.style.overflowY='auto';
 panel.style.overscrollBehavior='contain';
 onAuthStateChanged(auth,u=>{center.reset();host.hidden=u?.uid!==ADMIN_UID;host.style.display=host.hidden?'none':'inline-block';});})();

// V8.9 — Read-only membership analytics, explicitly loaded by admin.
(function(){
 const mount=()=>{
 const page=$('jdrClean_analytics');if(!page||$('jdr89Analytics'))return;
 const panel=document.createElement('section');panel.id='jdr89Analytics';panel.style.cssText='background:#0b192e;border:1px solid #315c89;border-radius:16px;padding:18px;margin:18px 0;color:#eaf4ff';
 const add=(parent,tag,text,style='')=>{const e=document.createElement(tag);e.textContent=text;e.style.cssText=style;parent.append(e);return e;};
 add(panel,'h2','💎 Membership Analytics · V8.9','margin:0 0 8px;font-size:21px');
 add(panel,'p','Read-only reports. Load on demand to conserve Firebase reads.');
 const load=add(panel,'button','Load / refresh membership analytics','padding:10px;border:1px solid #4385bb;border-radius:8px;background:#15375b;color:white;cursor:pointer');load.type='button';
 const status=add(panel,'p','Not loaded.','color:#a9c7e4');const out=add(panel,'div','');let generation=0;
 page.insertBefore(panel,page.children[2]||null);
 const fmt=n=>n.toLocaleString('en-PH');const peso=n=>'₱'+n.toLocaleString('en-PH',{maximumFractionDigits:2});const num=n=>Number.isFinite(Number(n))?Number(n):0;
 const tiers=['Bronze','Silver','Gold','Platinum','Legendary'];const tier=n=>n>=10000?4:n>=5000?3:n>=2500?2:n>=1000?1:0;
 onAuthStateChanged(auth,u=>{generation++;out.replaceChildren();status.textContent='Not loaded.';load.disabled=false;panel.hidden=u?.uid!==ADMIN_UID;});
 load.onclick=async()=>{
 if(auth.currentUser?.uid!==ADMIN_UID)return;const g=++generation;const valid=()=>g===generation&&auth.currentUser?.uid===ADMIN_UID;load.disabled=true;out.replaceChildren();status.textContent='Loading member summaries…';
 try{
 const [a,b,c]=await Promise.all([getDocs(collection(db,'members')),getDocs(collection(db,'memberRewards')),getDocs(query(collection(db,'memberRedemptionRequests'),where('status','==','pending')))]);if(!valid())return;
 const members=a.docs.map(d=>({id:d.id,...d.data()}));const rewards=new Map(b.docs.map(d=>[d.id,d.data()]));const rows=members.map(m=>({m,r:rewards.get(m.id)}));const activated=rows.filter(x=>x.r);const active=activated.filter(x=>x.r.status==='active');const sum=(list,k)=>list.reduce((s,x)=>s+num(x.r[k]),0);const points=sum(activated,'points');const lifetime=sum(activated,'lifetimePoints');
 const grid=add(out,'div','','display:grid;grid-template-columns:repeat(auto-fit,minmax(145px,1fr));gap:10px');
 const tile=(label,value)=>{const card=add(grid,'div','','padding:12px;background:#10243e;border:1px solid #294e74;border-radius:10px');add(card,'small',label,'color:#abc9e8');add(card,'strong',String(value),'display:block;font-size:23px;color:#8bcaff;margin-top:5px');};
 const month=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila',year:'numeric',month:'2-digit'});const now=month.format(new Date());const growth=members.filter(m=>m.createdAt?.toDate&&month.format(m.createdAt.toDate())===now).length;
 for(const [l,v] of [['Total members',members.length],['Active members',active.length],['Restricted / warning',activated.length-active.length],['Pending activation',rows.length-activated.length],['New members this month',growth],['Outstanding points',fmt(points)],['Lifetime points issued',fmt(lifetime)],['Theoretical reward value',peso(points/4)],['Pending reward requests',c.size],['Rewarded rentals',fmt(sum(activated,'completedRentals'))]])tile(l,v);
 add(out,'p','Theoretical value = outstanding points ÷ 4; not cash liability or guaranteed redeemable amount. Includes restricted balances.','font-size:12px;color:#a9c7e4');
 add(out,'h3','Membership rank distribution');const counts=tiers.map((_,i)=>activated.filter(x=>tier(num(x.r.lifetimePoints))===i).length);
 tiers.forEach((name,i)=>{const row=add(out,'div','','display:grid;grid-template-columns:85px 1fr 40px;gap:10px;align-items:center;margin:9px 0');add(row,'span',name);const track=add(row,'div','','height:9px;background:#20364d;border-radius:9px;overflow:hidden');add(track,'div','',`height:100%;width:${activated.length?100*counts[i]/activated.length:0}%;background:${['#cd955f','#cbd5e1','#eab308','#60a5fa','#a78bfa'][i]}`);add(row,'span',String(counts[i]));});
 add(out,'h3','Most loyal members · lifetime points');for(const x of [...activated].sort((x,y)=>num(y.r.lifetimePoints)-num(x.r.lifetimePoints)).slice(0,10)){add(out,'p',`${x.m.fullName||'Member'} · ${tiers[tier(num(x.r.lifetimePoints))]} · ${fmt(num(x.r.lifetimePoints))} pts · ${x.r.status||'Unknown'}`,'padding:10px;border:1px solid #294e74;border-radius:8px');}
 if(!activated.length)add(out,'p','No activated members.');
 const ledgerButton=add(out,'button','Load historical redemption totals','padding:10px;border:1px solid #4385bb;border-radius:8px;background:#15375b;color:white;cursor:pointer');ledgerButton.type='button';const ledgerOut=add(out,'p','Optional: reads redemption ledger records for registered members.');
 ledgerButton.onclick=async()=>{if(!valid())return;ledgerButton.disabled=true;ledgerOut.textContent='Loading redemption history…';let redeemed=0,approved=0,manual=0,failed=0;try{for(let i=0;i<members.length;i+=5){if(!valid())return;const batch=await Promise.allSettled(members.slice(i,i+5).map(m=>getDocs(query(collection(db,'memberPointsHistory',m.id,'records'),where('kind','==','redeem')))));for(const res of batch){if(res.status==='rejected'){failed++;continue;}for(const d of res.value.docs){const r=d.data();const n=-num(r.delta);if(n<=0)continue;redeemed+=n;if(r.requestId)approved+=n;else manual+=n;}}}if(valid())ledgerOut.textContent=(failed?`Partial totals (${failed} member queries failed). `:'')+`Redeemed points: ${fmt(redeemed)} · Approved request discounts: ${peso(approved/4)} · Manual redemption discounts: ${peso(manual/4)}. Recorded approvals, not verified payment deductions.`;}catch(e){if(valid())ledgerOut.textContent='Unable to load redemption totals: '+(e.code||e.message);}finally{if(valid())ledgerButton.disabled=false;}};
 status.textContent='Loaded '+new Date().toLocaleString('en-PH',{timeZone:'Asia/Manila'})+' PHT.'+(b.size!==activated.length?' Unmatched reward profiles excluded.':'');
 }catch(e){if(valid()){out.replaceChildren();status.textContent='Unable to load analytics: '+(e.code||e.message);}}finally{if(valid())load.disabled=false;}
 };
 };if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',mount);else if($('jdrClean_analytics'))mount();else document.addEventListener('DOMContentLoaded',mount);
})();

// V9.1: on-demand safety review. No background reads or automatic blacklist.
async function jdr91Review(name,uid,rows,phone){
 if(auth.currentUser?.uid!==ADMIN_UID)throw Error('Admin only');
 const key=normalizeCustomerName(name);
 const matches=await jdr911Matches(name,uid,phone);
 if(uid){const m=await getDocFromServer(doc(db,'memberRewards',uid));if(!m.exists()||m.data().status!=='active')throw Error('Member restricted or not activated. Review membership before proceeding.');}
 for(const r of matches.values())if(uid&&r.memberUid===uid&&r.status==='blacklisted')throw Error('Confirmed member safety restriction. Review Customer Safety first.');
 const overdue=rows.filter(r=>r.status==='rented'&&jdr93Overdue(r)&&(uid&&r.memberUid===uid||normalizeCustomerName(r.renterName)===key));
 if(!matches.size&&!overdue.length)return true;
 const details=[...matches.values()].map(r=>`${r.status.toUpperCase()} — ${r.customerName}${r.phoneMatch?" | EXACT PHONE MATCH":""}${r.facebookUrl?' | '+r.facebookUrl:''}`).concat(overdue.map(r=>`Overdue: ${r.renterName} — ${psnGameTitle(r.gameId)} — ${r.returnDate}`));
 return await jdrConfirm('CUSTOMER SAFETY REVIEW\n\n'+details.join('\n')+'\n\nA name or phone match is NOT proof of identity. Verify the Messenger profile or member identity. Cancel if confirmed blacklisted or uncertain. Continue only after manual review.');
}
async function jdr91MemberGuard(tx,uid){
 if(!uid)return;
 const [m,b]=await Promise.all([tx.get(doc(db,'memberRewards',uid)),tx.get(doc(db,'customerSafety','member_'+uid))]);
 if(!m.exists()||m.data().status!=='active'||(b.exists()&&b.data().status==='blacklisted'))throw Error('Member restricted or not activated. Review membership before proceeding.');
}

// V9.1.1 — fresh pre-save review and debounced inline advisory.
async function jdr911Matches(name,uid,phone){
 if(auth.currentUser?.uid!==ADMIN_UID)throw Error('Admin only');
 const key=normalizeCustomerName(name);
 // Include legacy records without normalizedName; one private collection read per check.
 const snap=await getDocsFromServer(collection(db,'customerSafety'));
 const matches=new Map();
 for(const d of snap.docs){const r=d.data();if(['warning','blacklisted'].includes(r.status)&&((key&&normalizeCustomerName(r.customerName)===key)||(uid&&r.memberUid===uid)||(jdr92Phone(phone)&&jdr92Phone(r.phoneNumber)===jdr92Phone(phone))))matches.set(d.id,{...r,phoneMatch:!!jdr92Phone(phone)&&jdr92Phone(r.phoneNumber)===jdr92Phone(phone)});}
 return matches;
}
(function(){
 const input=$('psnRenterName'),member=$('jdr85Member'),form=$('psnRentalForm');if(!input||!form)return;
 const hint=document.createElement('div');hint.setAttribute('role','status');hint.style.cssText='display:none;margin:8px 0;padding:10px;border:1px solid #eabf42;border-radius:9px;background:#302719;color:#ffe18a;white-space:pre-wrap;font-size:13px';input.after(hint);
 let timer,seq=0;
 function check(){clearTimeout(timer);const token=++seq;hint.style.display='none';hint.textContent='';const name=input.value.trim(),uid=$('psnRentalEditId').value?psnRentals.find(r=>r.id===$('psnRentalEditId').value)?.memberUid:member?.value;if((name.length<3&&!jdr92Phone($('jdr92RentalPhone').value))||auth.currentUser?.uid!==ADMIN_UID)return;
 timer=setTimeout(async()=>{try{const matches=await jdr911Matches(name,uid,$("jdr92RentalPhone").value);if(token!==seq||input.value.trim()!==name||auth.currentUser?.uid!==ADMIN_UID)return;if(matches.size){hint.textContent='⚠️ CUSTOMER SAFETY WARNING\n'+[...matches.values()].map(r=>String(r.status).toUpperCase()+' — '+r.customerName+(r.phoneMatch?' | EXACT PHONE MATCH':'')).join('\n')+'\nPossible identity match. Verify before proceeding.';hint.style.display='block';}}catch(e){if(token===seq){hint.textContent='Safety preview unavailable. A fresh check is required before saving.';hint.style.display='block';}}},900);
 }
 input.addEventListener('input',check);document.addEventListener('input',e=>{if(e.target.id==='jdr92RentalPhone')check();});member?.addEventListener('change',check);form.addEventListener('reset',()=>{clearTimeout(timer);++seq;hint.style.display='none';hint.textContent='';});onAuthStateChanged(auth,u=>{if(u?.uid!==ADMIN_UID){clearTimeout(timer);++seq;hint.style.display='none';hint.textContent='';}});
})();
{const base=$('psnRenterName');const wrap=document.createElement('div');const label=document.createElement('label');label.htmlFor='jdr92RentalPhone';label.textContent='Mobile number (09… or +country code)';const field=document.createElement('input');field.id='jdr92RentalPhone';field.type='tel';field.maxLength=30;field.placeholder='09XX XXX XXXX';wrap.append(label,field);base.parentElement.after(wrap);}

{const base=$('blacklistName');const wrap=document.createElement('div');const label=document.createElement('label');label.htmlFor='jdr92SafetyPhone';label.textContent='Mobile number (09… or +country code)';const field=document.createElement('input');field.id='jdr92SafetyPhone';field.type='tel';field.maxLength=30;field.placeholder='09XX XXX XXXX';wrap.append(label,field);base.parentElement.after(wrap);}

function jdr92Phone(raw){let s=String(raw||'').trim().replace(/[\s().-]/g,'');if(/^09\d{9}$/.test(s))s='+63'+s.slice(1);else if(/^639\d{9}$/.test(s))s='+'+s;if(/^\+63/.test(s)&&!/^\+639\d{9}$/.test(s))return '';return /^\+[1-9]\d{7,14}$/.test(s)?s:'';}

// V9.3 — Philippine rental clock; legacy date fields remain unchanged.
function jdr93Clock(value){
 if(!value)return '';
 const d=new Date(value);if(!Number.isFinite(d.getTime()))return '';
 return new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Manila',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(d);
}
function jdr93Fields(){
 for(const [base,id,label] of [['psnStartDate','jdr93StartTime','Start time (PHT)'],['psnReturnDate','jdr93ReturnTime','Return time (PHT)']]){
  if($(id))continue;
  const wrap=document.createElement('div'), l=document.createElement('label'), input=document.createElement('input');
  l.htmlFor=id;l.textContent=label;input.id=id;input.type='time';input.step=60;input.style.width='100%';wrap.append(l,input);$(base).after(wrap);
 }
}
function jdr93Calculate(){
 if($('psnRentalEditId').value)return;
 const start=$('psnStartDate').value,plan=$('jdrSwapPlan').value;
 if(!start||!['weekly','fortnight','single','unli'].includes(plan))return;
 const d=new Date(start+'T00:00:00Z');if(!Number.isFinite(d.getTime()))return;
 if(plan==='weekly'||plan==='fortnight')d.setUTCDate(d.getUTCDate()+(plan==='weekly'?7:14));
 else {const day=d.getUTCDate();d.setUTCDate(1);d.setUTCMonth(d.getUTCMonth()+1);const last=new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,0)).getUTCDate();d.setUTCDate(Math.min(day,last));}
 $('psnReturnDate').value=d.toISOString().slice(0,10);$('jdr93ReturnTime').value=$('jdr93StartTime').value;
}
function jdr93Prefill(r){
 jdr93Fields();
 $('jdr93StartTime').value=r?jdr93Clock(r.startAt):jdr93Clock(new Date());
 $('jdr93ReturnTime').value=r?jdr93Clock(r.returnAt):$('jdr93StartTime').value;
 if(!r){$('psnStartDate').value=jdr94Today();jdr93Calculate();}
}
function jdr93Times(start,end,fresh){
 jdr93Fields();const a=$('jdr93StartTime').value,b=$('jdr93ReturnTime').value;
 if(fresh&&(!start||!a||!b))throw Error('Start and return date/time required.');
 if(a&&!start)throw Error('Start date required.');
 const startAt=a?new Date(start+'T'+a+':00+08:00').toISOString():null;
 const returnAt=b?new Date(end+'T'+b+':00+08:00').toISOString():null;
 if(startAt&&returnAt&&returnAt<=startAt)throw Error('Return must be after rental start.');
 return {startAt,returnAt};
}
function jdr93Extend(r,date){const t=jdr93Clock(r.returnAt);return {returnAt:t?new Date(date+'T'+t+':00+08:00').toISOString():null};}
function jdr93Overdue(r){const t=r.returnAt?Date.parse(r.returnAt):NaN;return Number.isFinite(t)?t<=Date.now():!!r.returnDate&&r.returnDate<todayISO();}
function jdr93Label(date,exact){return (date||'Not set')+(exact?' '+jdr93Clock(exact)+' PHT':'');}
jdr93Fields();
for(const id of ['psnStartDate','jdr93StartTime','jdrSwapPlan'])$(id).addEventListener('change',jdr93Calculate);
$('psnRentalForm').addEventListener('reset',()=>setTimeout(()=>{if(!$('psnRentalEditId').value)jdr93Prefill(null);},0));

// V9.4 — Deposit ledger on private rental document; no additional polling.
function jdr94Today(){const p=Object.fromEntries(new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Manila',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date()).map(x=>[x.type,x.value]));return `${p.year}-${p.month}-${p.day}`;}
function jdr94Amount(){const raw=$('jdr94Deposit').value;const n=Number(raw);if(raw.trim()===''||!Number.isFinite(n)||n<0||n>100000000||Math.abs(n*100-Math.round(n*100))>1e-6)throw Error('Enter a valid deposit amount (0 or more, up to 2 decimals).');return Math.round(n*100)/100;}
function jdr94Paint(r,id){
 let box=$('jdr94Box');
 if(!box){box=document.createElement('section');box.id='jdr94Box';box.style.cssText='border:1px solid #32699e;border-radius:12px;padding:14px;margin:12px 0;background:#0d213c';
 box.innerHTML=`<strong>🛡️ Security Deposit</strong><div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin-top:10px"><div><label for="jdr94Deposit">Deposit received (₱)</label><input id="jdr94Deposit" type="number" min="0" max="100000000" step="0.01" value="100" style="width:100%"></div><div><label>Deposit status</label><p id="jdr94Status"></p></div></div><p id="jdr94Total"></p><small id="jdr94History"></small><div id="jdr94Actions" style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px"></div><small>Deposit is separate from rental income and reward points. Refunds are recorded only after actual payment.</small>`;
 $('jdrNewRentalHelp').after(box);$('jdr94Deposit').addEventListener('input',()=>jdr94Paint(null,''));$('jdrNewRentalAmount').addEventListener('input',()=>{if(!$('psnRentalEditId').value)jdr94Paint(null,'');});
 $('psnRentalForm').addEventListener('reset',()=>setTimeout(()=>{box.dataset.rentalId='reset';jdr94Paint(null,$('psnRentalEditId').value);},0));}
 const input=$('jdr94Deposit'),fresh=!id,changed=box.dataset.rentalId!==id;box.dataset.rentalId=id;
 if(fresh){if(changed)input.value='100';input.readOnly=false;const n=Number(input.value),fee=Number($('jdrNewRentalAmount').value);$('jdr94Status').textContent=n>0?'🟡 Held upon save':'⚪ No Deposit';$('jdr94Total').textContent=$('jdrNewRentalAmount').value===''?'Total to collect: waiting for rental price / voucher check':'Total to collect (confirm received on Save): ₱'+(Math.max(0,fee||0)+Math.max(0,n||0)).toFixed(2);$('jdr94History').textContent='';$('jdr94Actions').replaceChildren();return;}
 input.readOnly=true;input.value=r?.depositAmount??'';const status=r?.depositStatus||'legacy';$('jdr94Status').textContent=({held:'🟡 Held',refunded:'🟢 Refunded',forfeited:'🔴 Forfeited',none:'⚪ No Deposit',legacy:'Not recorded'})[status]||'Unknown';$('jdr94Total').textContent='Refundable balance: ₱'+(status==='held'?Number(r.depositAmount).toFixed(2):'0.00');const stamp=x=>x?.toDate?.()?.toLocaleString('en-PH',{timeZone:'Asia/Manila'})||'';$('jdr94History').textContent=[r?.depositReceivedAt?'Received: '+stamp(r.depositReceivedAt):'',r?.depositSettledAt?'Settled: '+stamp(r.depositSettledAt):'',r?.depositReason||''].filter(Boolean).join(' • ');
 const actions=$('jdr94Actions');actions.replaceChildren();if(status==='held'&&r){for(const [label,kind] of [['Refund Deposit','refunded'],['Forfeit Deposit','forfeited']]){const b=document.createElement('button');b.type='button';b.textContent=label;b.onclick=()=>jdr94Settle(r,kind,b);actions.append(b);}}
}
async function jdr94Settle(r,kind,button){if(button.disabled)return;button.disabled=true;try{if(auth.currentUser?.uid!==ADMIN_UID)throw Error('Admin only');const reason=await jdr902Form(kind==='refunded'?'Record deposit refund':'Record deposit forfeiture',`${r.renterName} — ₱${Number(r.depositAmount).toFixed(2)}`,[{key:'reason',label:kind==='refunded'?'Actual refund reference / note':'Documented violation and agreement basis',type:'textarea'}],v=>{if(!v.reason.trim())throw Error('Reason required.');return v.reason.trim();},'Review');if(!reason)return;if(!await jdrConfirm(kind==='refunded'?'Confirm money has already been refunded? This records the refund; it does not send money.':'Confirm forfeiture under the rental agreement?'))return;
 const rr=doc(db,'psnRentals',r.id),hr=doc(collection(db,'psnRentalHistory'));await runTransaction(db,async tx=>{const snap=await tx.get(rr);if(!snap.exists())throw Error('Rental missing.');const x=snap.data();if(x.depositStatus!=='held'||x.depositAmount!==r.depositAmount||x.depositAmount<=0)throw Error('Deposit already settled or changed. Refresh.');if(kind==='refunded'&&x.status!=='returned')throw Error('Mark Returned after verifying return proof first.');tx.update(rr,{depositStatus:kind,depositSettledAt:serverTimestamp(),depositReason:reason,depositSettledBy:auth.currentUser.uid,updatedAt:serverTimestamp()});tx.set(hr,{action:'Deposit '+kind,rentalId:r.id,accountId:x.accountId,gameId:x.gameId,gameName:psnGameTitle(x.gameId),slot:x.slot,renterName:x.renterName,details:`₱${x.depositAmount.toFixed(2)} — ${reason}`,createdAt:serverTimestamp()});});await psnLoad();jdr94Paint(psnRentals.find(x=>x.id===r.id),r.id);jdrNotice('Deposit '+kind+' recorded.');}catch(e){jdrNotice(e.message);}finally{button.disabled=false;}}
// Smart PSN Finder: memory-only filtering, no additional listeners or automatic reads.
function jdrFinderRender(){
 const host=$('jdrFinder'),out=$('jdrFinderResults'),select=$('jdrFinderGame');if(!host||!out||!select)return;
 const allowed=auth.currentUser?.uid===ADMIN_UID;host.hidden=!allowed;out.replaceChildren();if(!allowed)return;
 const previous=select.value;
 select.replaceChildren(psnOption('','Select a game'));
 for(const [id,g] of [...gameCache].filter(([id,g])=>g.status!=='upcoming').sort((a,b)=>gameName(a[1]).localeCompare(gameName(b[1]))))select.append(psnOption(id,gameName(g)));
 select.value=previous; if(!select.value)select.value='';
 $('jdrFinderRefresh').disabled=jdrFinderLoading>0;
 const status=$('jdrFinderStatus');
 if(jdrFinderLoading){status.textContent='Updating PSN records…';return;}
 if(jdrFinderFailed||!jdrFinderLoadedAt){status.textContent='PSN data unavailable. Refresh when ready.';return;}
 status.textContent='Last PSN load: '+jdrFinderLoadedAt.toLocaleString('en-PH',{timeZone:'Asia/Manila'})+' PH • Saved records, not live';
 const id=select.value;if(!id){psnLine(out,'p','Choose a game to find available emails.');return;}
 const filter=$('jdrFinderSlot').value;
 const owners=psnAccounts.filter(a=>(a.gameIds||[]).includes(id)&&a.email);
 const slots=filter==='all'?['trophy','nonTrophy']:[filter];
 let count=0;const dates=[];
 for(const a of owners){
  const free=slots.filter(s=>jdr10Free(a,s,psnRentals));
  for(const r of psnRentals.filter(r=>r.accountId===a.id&&r.gameId===id&&slots.includes(r.slot)&&r.status==='rented'))if(r.returnDate)dates.push(r.returnDate);
  if(!free.length)continue;count+=free.length;
  const row=document.createElement('div');row.className='psn-entry';psnLine(row,'strong',a.email);psnLine(row,'small',free.map(psnSlotLabel).join(' • ')+' — Available in saved records');
  const actions=document.createElement('div');actions.className='psn-actions';
  const copy=document.createElement('button');copy.type='button';copy.textContent='Copy email';copy.onclick=async()=>{try{await navigator.clipboard.writeText(a.email);copy.textContent='Copied!';}catch(e){jdrNotice('Copy unavailable. Select the email manually.');}};actions.append(copy);
  for(const s of free){const b=document.createElement('button');b.type='button';b.textContent='Assign '+psnSlotLabel(s);b.onclick=()=>{
   if(auth.currentUser?.uid!==ADMIN_UID||jdrFinderLoading||jdrFinderFailed||!jdr10Free(a,s,psnRentals))return;
   if(jdrRentalsMounted)jdrSwitchManageTab('game');
   psnClearRental();$('jdr85Member').value='';openModal('rentalManagementModal');
   jdrGameFirstPrefill(id,a.id);$('psnRentalSlot').value=s;$('psnRentalStatus').value='rented';jdrToggleNewRentalPayment();$('psnRentalForm').scrollIntoView({block:'start'});
  };actions.append(b);}row.append(actions);out.append(row);
 }
 if(!count)psnLine(out,'p',owners.length?'No available matching slots.':'No linked PSN accounts.');
 if(!count&&dates.length)psnLine(out,'small','Earliest recorded return: '+dates.sort()[0]+' — verify actual return before renting.');
 if(count)status.textContent+=' • '+count+' matching slot(s)';
}
$('jdrFinderGame').onchange=jdrFinderRender;
$('jdrFinderSlot').onchange=jdrFinderRender;
$('jdrFinderRefresh').onclick=()=>psnLoad(false);
/* V10.2 — Permanent sales, conversion and verified recovery. Cached inventory; no new listeners. */
// V10.12.2 — Firestore map key order is not an inventory change. Preserve exact timestamp precision.
function jdr10Canonical(value){
 if(value===null||typeof value!=='object')return value;
 if(typeof value.toMillis==='function'&&Number.isInteger(value.seconds)&&Number.isInteger(value.nanoseconds))return ['__jdrTimestamp',value.seconds,value.nanoseconds];
 if(value instanceof Date)return ['__jdrDate',value.getTime()];
 if(Array.isArray(value))return value.map(jdr10Canonical);
 return Object.fromEntries(Object.keys(value).sort().map(k=>[k,jdr10Canonical(value[k])]));
}
function jdr10Revision(g){return JSON.stringify(jdr10Canonical([g.inventoryRevision||null,g.updatedAt||null,g.status||'',g.trophyStatus||'',g.nonTrophyStatus||'',g.trophyDate||'',g.nonTrophyDate||'',g.permanentSale||null,g.permanentSoldTrophy||0,g.permanentSoldNonTrophy||0,g.lastPermanentReleaseId||null]));}
function jdr10Money(raw,allowZero=false){const v=Number(raw);if(String(raw).trim()===''||!Number.isFinite(v)||v<(allowZero?0:0.01)||v>100000000||Math.abs(v*100-Math.round(v*100))>1e-5)throw Error('Enter a valid peso amount with at most two decimal places.');return Math.round(v*100)/100;}
function jdr10Config(g){const x=g?.permanentSale||{};return {enabled:x.enabled===true,trophyEnabled:x.trophyEnabled===true,nonTrophyEnabled:x.nonTrophyEnabled===true,trophyPrice:Number(x.trophyPrice||0),nonTrophyPrice:Number(x.nonTrophyPrice||0)};}
function jdr10Offer(g,slot){const x=jdr10Config(g);return x.enabled&&x[slot+'Enabled']&&x[slot+'Price']>0&&g?.status!=='upcoming';}
function jdr10Guard(){if(auth.currentUser?.uid!==ADMIN_UID)throw Error('Admin access required.');}
function jdr101bActiveRental(r,a,slot,gameId,rentals){return !!r&&!!a&&r.status==='rented'&&!r.permanentSaleId&&r.depositStatus!=='held'&&!(Number(r.depositAmount||0)>0&&!['refunded','forfeited'].includes(r.depositStatus))&&r.accountId===a.id&&r.gameId===gameId&&r.slot===slot&&!!String(r.renterName||'').trim()&&!jdr10Sold(a,slot)&&rentals.filter(x=>x.accountId===a.id&&x.slot===slot&&x.status!=='returned').length===1;}
if(!$('jdr10HistoryLoad')||!$('jdr10Mode')||!$('jdr102Version')||!$('jdr102Demo')){
 $('jdr10Open').onclick=()=>jdrNotice('Please refresh after the V10.2 admin.html update. Permanent Sales is temporarily unavailable.');
}else{
 const el=$,msg=el('jdr10Message');let records=[],busy=false,ready=false;
 const PAGE_SIZE=10;let pages=[],pageIndex=-1,historyLoaded=false,historyEnd=false;const recoveryCache=new Map();
 function inventoryReady(){return !!jdrFinderLoadedAt&&!jdrFinderFailed&&!jdrFinderLoading;}
 function paintHistoryButtons(){el('jdr10HistoryLoad').disabled=busy;el('jdr10HistoryPrev').disabled=busy||pageIndex<=0;el('jdr10HistoryNext').disabled=busy||!historyLoaded||(pageIndex>=pages.length-1&&historyEnd);}
 function guard(){jdr10Guard();if(!ready)throw Error('Refresh records before proceeding.');}
 function upgrading(){return el('jdr10Mode').value==='upgrade';}
 function controls(){for(const id of ['jdr10Refresh','jdr10Close','jdr10Game','jdr10Slot','jdr10Account','jdr10Save','jdr10Record','jdr10Mode','jdr10Renter','jdr10Credit','jdr10Buyer','jdr10Amount','jdr10Note','jdr10Proof','jdr10Enabled','jdr10TEnabled','jdr10NEnabled','jdr10TPrice','jdr10NPrice'])el(id).disabled=busy||(!ready&&!['jdr10Refresh','jdr10Close'].includes(id));if(!busy&&ready){el('jdr10Account').disabled=upgrading();el('jdr10Record').disabled=!inventoryReady()||!el('jdr10Account').value||(upgrading()&&!el('jdr10Renter').value);}paintHistoryButtons();}
 function updateAmount(){const g=gameCache.get(el('jdr10Game').value),price=jdr10Config(g)[el('jdr10Slot').value+'Price'];el('jdr10ListPrice').textContent=money(price);if(upgrading()){const credit=Number(el('jdr10Credit').value);el('jdr10Amount').value=Number.isFinite(credit)&&credit>=0&&credit<price?(Math.round(price*100)-Math.round(credit*100))/100:'';}el('jdr10Preview').textContent=el('jdr10Account').selectedOptions[0]?.value?`${gameName(g)} • ${psnSlotLabel(el('jdr10Slot').value)} • ${el('jdr10Account').selectedOptions[0].textContent} • ${el('jdr10Buyer').value||'Buyer not entered'} • ${money(el('jdr10Amount').value||0)}`:'Choose a game and eligible slot to preview.';}
 function pickRenter(){const x=psnRentals.find(r=>r.id===el('jdr10Renter').value),a=psnAccounts.find(a=>a.id===x?.accountId);el('jdr10Account').replaceChildren(psnOption('','Select existing renter first'));if(x&&a){el('jdr10Account').append(psnOption(a.id,a.email));el('jdr10Account').value=a.id;el('jdr10Buyer').value=x.renterName;}else el('jdr10Buyer').value='';el('jdr10Proof').checked=false;updateAmount();controls();}

 async function act(fn){if(busy)return;busy=true;controls();msg.textContent='Working…';try{jdr10Guard();await fn();}catch(e){msg.textContent='❌ '+(e.message||e);}finally{busy=false;controls();}}
 function renderHistory(){
  const q=el('jdr10Search').value.trim().toLowerCase(),host=el('jdr10History');host.replaceChildren();
  el('jdr10Total').textContent=historyLoaded?money(records.reduce((n,x)=>n+Number(x.amount||0)-Number(x.refundAmount||0),0)):'—';
  el('jdr10Count').textContent=historyLoaded?String(records.length):'—';
  el('jdr10TrophyCount').textContent=historyLoaded?String(records.filter(x=>x.slot==='trophy').length):'—';
  el('jdr10NonCount').textContent=historyLoaded?String(records.filter(x=>x.slot==='nonTrophy').length):'—';
  el('jdr10HistoryPage').textContent=historyLoaded?'Page '+(pageIndex+1)+' • '+records.length+' records • Search filters this page only.':'History not loaded. Click Load / refresh history.';
  if(!historyLoaded){psnLine(host,'p','Sales history is loaded only when requested, to save Firestore reads.');return;}
  const rows=records.filter(x=>[x.buyerName,x.gameName,x.email,x.paymentReference].join(' ').toLowerCase().includes(q));
  if(!rows.length)psnLine(host,'p','No matching sales on this page.');
  for(const x of rows){const card=document.createElement('div');card.className='psn-entry';psnLine(card,'strong',`${x.gameName} • ${psnSlotLabel(x.slot)} • ${money(x.amount)}`);psnLine(card,'small',`Buyer: ${x.buyerName} • ${x.email}`);psnLine(card,'small',`${x.saleDate} • Original payment ${money(x.amount)}`);const badge=psnLine(card,'span',jdr102Status(x.status));badge.className='jdr102-chip '+(['cancelled','refunded'].includes(x.status)?'jdr102-busy':x.status==='sold'?'jdr102-sold':'jdr102-review');if(x.recoveryReason)psnLine(card,'small','Review: '+x.recoveryReason);if(['cancelled','refunded'].includes(x.status)){psnLine(card,'small','Refund recorded: '+money(x.refundAmount)+' • Net sale: '+money(Number(x.amount)-Number(x.refundAmount||0)));psnLine(card,'small','Closure reason: '+(x.cancelReason||'')+' • '+(x.refundDate||''));psnLine(card,'small','Access evidence: '+(x.accessProof||''));if(x.refundReference)psnLine(card,'small','Refund reference: '+x.refundReference);}if(x.rentalId)psnLine(card,'small','👑 Rental upgrade • Original rental '+x.rentalId+' • List price '+money(x.listPrice)+' • Approved discount '+money(x.discount));if(x.paymentReference)psnLine(card,'small',x.paymentReference);psnLine(card,'small','Sale ID: '+x.id);if(['sold','under-review','pending-return'].includes(x.status))appendRecovery(card,x);host.append(card);}
 }

 function jdr102Status(status){return ({sold:'ACTIVE • SLOT LOCKED','under-review':'UNDER REVIEW • SLOT LOCKED','pending-return':'PENDING RETURN • SLOT LOCKED',cancelled:'CANCELLED • SLOT RELEASED',refunded:'REFUND RECORDED • SLOT RELEASED'})[status]||'UNKNOWN • DO NOT RELEASE';}
 function jdr102Remember(x,patch){const updated={...x,...patch};recoveryCache.set(x.id,updated);records=records.map(r=>r.id===x.id?updated:r);renderHistory();}
 function jdr102Text(value,label){const v=String(value||'').trim();if(!v||v.length>250)throw Error(label+' is required (1–250 characters).');return v;}
 function appendRecovery(card,x,demo=false){
  const detail=document.createElement('details');detail.className='jdr102-recovery';psnLine(detail,'summary','Manage sale / recovery');
  const body=document.createElement('div');body.className='jdr102-fields';detail.append(body);card.append(detail);
  psnLine(body,'p','Review does not release access or change inventory. Never refund or release on the basis of a date alone.');
  const field=(label,type='text',value='')=>{const wrapper=document.createElement('label');wrapper.textContent=label;const input=document.createElement('input');input.type=type;input.value=value;if(type==='text')input.maxLength=250;wrapper.append(input);body.append(wrapper);return input;};
  const reason=field('Reason / notes','text',x.recoveryReason||'');
  const bar=document.createElement('div');bar.className='jdr10-toolbar';body.append(bar);
  for(const [target,label] of [['under-review','Under review'],['pending-return','Pending return'],['sold','Resume active']]){if(x.status===target)continue;const btn=psnLine(bar,'button',label);btn.type='button';if(demo){btn.disabled=true;continue;}btn.onclick=()=>act(async()=>{const why=jdr102Text(reason.value,'Review reason');if(!await jdrConfirm('Change sale status to '+jdr102Status(target)+'?\n\nThe slot stays locked. No refund or return is recorded.')){msg.textContent='No change.';return;}const sr=doc(db,'permanentSales',x.id);const patch={status:target,recoveryReason:why,recoveryUpdatedAt:serverTimestamp(),recoveryUpdatedBy:ADMIN_UID};await runTransaction(db,async tx=>{const s=await tx.get(sr);if(!s.exists()||s.data().status!==x.status||s.data().accountId!==x.accountId||s.data().slot!==x.slot)throw Error('Sale status changed. Refresh history.');tx.update(sr,patch);});jdr102Remember(x,patch);msg.textContent='✅ Review status saved. Inventory remains locked.';});}
  if(x.status!=='pending-return')return;
  psnLine(body,'h4','Final verified release');
  psnLine(body,'p','Only after the buyer no longer has access and any agreed refund has actually been sent. A converted rental stays closed; its original rental income is unchanged.');
  const proof=field('Access removal evidence / reference');const refund=field('Actual refund already paid (₱)','number','0');refund.min='0';refund.max=String(x.amount);refund.step='0.01';
  const ref=field('Refund payment reference (required if refund > 0)');const date=field('Refund / closure date','date',todayISO());date.max=todayISO();
  const preview=psnLine(body,'p','Net sale proceeds after refund: '+money(x.amount));refund.oninput=()=>{const n=Number(refund.value);preview.textContent=Number.isFinite(n)&&n>=0&&n<=Number(x.amount)?'Net sale proceeds after refund: '+money(Number(x.amount)-n):'Refund exceeds original sale payment.';};
  const verify=document.createElement('label');verify.className='jdr10-check';const check=document.createElement('input');check.type='checkbox';verify.append(check,document.createTextNode('I verified buyer access is removed, the other slot is unaffected, and any entered refund has already been paid.'));body.append(verify);
  const btn=psnLine(body,'button','Confirm cancellation & release slot');btn.type='button';btn.className='jdr102-release';btn.disabled=true;if(demo){btn.textContent='Demo only — no sale or refund saved';check.disabled=true;return;}check.onchange=()=>{btn.disabled=!check.checked;};
  btn.onclick=()=>act(async()=>{if(!check.checked)throw Error('Verify actual removal of buyer access first.');const values={cancelReason:jdr102Text(reason.value,'Cancellation reason'),accessProof:jdr102Text(proof.value,'Access removal evidence'),refundAmount:jdr10Money(refund.value,true),refundReference:String(ref.value||'').trim(),refundDate:date.value};if(values.refundAmount>Number(x.amount))throw Error('Refund cannot exceed this permanent sale payment.');if(values.refundReference.length>250||(values.refundAmount>0&&!values.refundReference))throw Error('Enter actual refund payment reference.');if(!/^\d{4}-\d{2}-\d{2}$/.test(values.refundDate)||values.refundDate>todayISO())throw Error('Choose an actual date, not a future date.');if(!await jdrConfirm('FINAL RELEASE?\n\n'+x.gameName+' • '+psnSlotLabel(x.slot)+'\nBuyer: '+x.buyerName+'\nRefund already paid: '+money(values.refundAmount)+'\n\nThis will remove the inventory lock only after server verification. Original rental and sale history remain. No money is sent by this dashboard.')){msg.textContent='No change.';return;}await jdr102Release(x,values);});
 }
 async function jdr102Release(x,values){
  jdr10Guard();const {gameId,accountId,slot}=x;if(!['trophy','nonTrophy'].includes(slot))throw Error('Invalid slot.');
  const sr=doc(db,'permanentSales',x.id),gr=doc(db,'games',gameId),ar=doc(db,'psnAccounts',accountId),fr=doc(db,'adminFinanceTransactions','permanent_refund_'+x.id);
  const base=await getDocFromServer(gr);if(!base.exists())throw Error('Game missing. Slot remains locked.');
  const [as,rs,ars]=await Promise.all([getDocsFromServer(query(collection(db,'psnAccounts'),where('gameIds','array-contains',gameId))),getDocsFromServer(query(collection(db,'psnRentals'),where('gameId','==',gameId))),getDocsFromServer(query(collection(db,'psnRentals'),where('accountId','==',accountId)))]);
  const ownerRefs=as.docs.map(d=>d.ref),rentalRefs=[...new Map([...rs.docs,...ars.docs].map(d=>[d.id,d.ref])).values()];if(!ownerRefs.some(r=>r.id===accountId))throw Error('Account no longer linked. Slot remains locked.');
  const result=await runTransaction(db,async tx=>{
   const [s,g,existingRefund,...rest]=await Promise.all([tx.get(sr),tx.get(gr),tx.get(fr),...ownerRefs.map(r=>tx.get(r)),...rentalRefs.map(r=>tx.get(r))]);
   if(!s.exists()||!g.exists()||existingRefund.exists()||jdr10Revision(g.data())!==jdr10Revision(base.data()))throw Error('Sale, refund or game changed. Refresh history and verify.');
   const sale=s.data(),gd=g.data();if(sale.status!=='pending-return'||sale.accountId!==accountId||sale.gameId!==gameId||sale.slot!==slot||sale.amount!==x.amount||sale.buyerName!==x.buyerName||sale.email!==x.email||values.refundAmount>sale.amount)throw Error('Sale changed or is not pending return.');
   const owners=rest.slice(0,ownerRefs.length).filter(d=>d.exists()).map(d=>({...d.data(),id:d.id})),rentals=rest.slice(ownerRefs.length).filter(d=>d.exists()).map(d=>({...d.data(),id:d.id}));const account=owners.find(a=>a.id===accountId);
   if(!account||account.email!==sale.email||account.gameIds?.length!==1||account.gameIds[0]!==gameId||account.permanentSlots?.[slot]!==x.id||rentals.some(r=>r.accountId===accountId&&r.slot===slot&&r.status!=='returned'))throw Error('Account identity, lock or rental conflict. Slot remains locked.');
   const oldCount=owners.filter(a=>jdr10Sold(a,slot)).length;if(oldCount<1||Number(gd[jdr10CountKey(slot)]||0)!==oldCount)throw Error('Public sold count does not match inventory. Reconcile before release.');
   const locks={...account.permanentSlots};delete locks[slot];const projected=owners.map(a=>a.id===accountId?{...a,permanentSlots:locks}:a);const pub=jdrPublicSlotFromRentals(gameId,slot,projected,rentals);if(!pub||pub.soldCount!==oldCount-1||pub.status!=='available')throw Error('Unable to verify freed slot. No change.');
   const finalPatch={...values,status:values.refundAmount>0?'refunded':'cancelled',refundFinanceId:values.refundAmount>0?fr.id:'',cancelledAt:serverTimestamp(),cancelledBy:ADMIN_UID};
   const gamePatch={...jdr10PublicFields(slot,pub),status:derivedGameStatus(slot==='trophy'?pub.status:getSlotStatus(gd,'trophy'),slot==='nonTrophy'?pub.status:getSlotStatus(gd,'nonTrophy'),gd.status),lastPermanentReleaseId:x.id,updatedAt:serverTimestamp()};
   tx.update(sr,finalPatch);tx.update(ar,{permanentSlots:locks,updatedAt:serverTimestamp()});tx.update(gr,gamePatch);
   if(values.refundAmount>0)tx.set(fr,{type:'expense',category:'Permanent refund',date:values.refundDate,amount:values.refundAmount,description:`${sale.buyerName} — ${sale.gameName} — ${psnSlotLabel(slot)} — Permanent sale refund`,reference:fr.id,permanentSaleId:x.id,accountId,gameId,slot,createdAt:serverTimestamp(),createdBy:ADMIN_UID});
   return {finalPatch,account:{...account,permanentSlots:locks},game:{...gd,...gamePatch}};
  });
  try{jdr102Remember(x,result.finalPatch);psnAccounts=psnAccounts.map(a=>a.id===accountId?result.account:a);gameCache.set(gameId,result.game);const docs=[...gameCache].map(([id,data])=>({id,data:()=>data}));await loadAdminGames(new Map([['games',Promise.resolve({size:docs.length,forEach:fn=>docs.forEach(fn)})]]));psnRender();psnLibraryRender();renderPsnExpiryAlerts();v4RenderCalendar();if(jdrRentalsMounted)jdrGameRentalFilter();$('v4FinanceStatus').textContent='Permanent recovery recorded. Refresh Finances for updated totals.';await load(false);msg.textContent='✅ Sale closed; verified slot released. Refund record '+(values.refundAmount>0?'saved':'not required')+'. No money sent by dashboard.';}catch(err){ready=false;msg.textContent='✅ Release committed for sale '+x.id+'. Local refresh failed: '+err.message+'. Do not repeat. Refresh inventory and history.';}
 }

 function showHistoryPage(i){pageIndex=i;records=pages[i].map(d=>recoveryCache.get(d.id)||({...d.data(),id:d.id}));historyLoaded=true;renderHistory();paintHistoryButtons();}
 async function fetchHistory(reset=false){
  const col=collection(db,'permanentSales'),constraints=[orderBy('createdAt','desc')];
  if(!reset&&pages.length){const last=pages[pages.length-1].at(-1);if(!last)return;constraints.push(startAfter(last));}
  constraints.push(limit(PAGE_SIZE));
  const result=await getDocsFromServer(query(col,...constraints));
  if(reset){recoveryCache.clear();pages=[result.docs];historyEnd=result.size<PAGE_SIZE;showHistoryPage(0);}
  else if(result.empty){historyEnd=true;paintHistoryButtons();msg.textContent='No more sales records.';return;}
  else{pages.push(result.docs);historyEnd=result.size<PAGE_SIZE;showHistoryPage(pages.length-1);}
  msg.textContent='Sales history loaded. Up to 10 records per page.';
 }
 function choices(){const gameId=el('jdr10Game').value,slot=el('jdr10Slot').value,g=gameCache.get(gameId),a=el('jdr10Account'),renter=el('jdr10Renter');const oldAccount=a.value,oldRenter=renter.value;const upgrade=upgrading();el('jdr10UpgradeFields').hidden=!upgrade;el('jdr10Buyer').readOnly=upgrade;el('jdr10Amount').readOnly=upgrade;el('jdr10ProofText').textContent=upgrade?'I verified this is the same renter, actual console access, the additional payment and access terms. No return of access is being recorded.':'I verified the buyer, actual free slot, payment and access terms.';el('jdr10Record').textContent=upgrade?'Convert Rental to Permanent':'Confirm Permanent Sale';a.replaceChildren(psnOption('','Select available PSN account'));renter.replaceChildren(psnOption('','Select active renter'));if(ready&&inventoryReady()&&jdr10Offer(g,slot)){const emailCounts=new Map();for(const x of psnAccounts){const k=String(x.email||'').trim().toLowerCase();emailCounts.set(k,(emailCounts.get(k)||0)+1);}const owners=psnAccounts.filter(x=>x.email&&emailCounts.get(String(x.email).trim().toLowerCase())===1&&x.gameIds?.length===1&&x.gameIds[0]===gameId);if(upgrade){for(const x of psnRentals){const owner=owners.find(a=>a.id===x.accountId);if(jdr101bActiveRental(x,owner,slot,gameId,psnRentals))renter.append(psnOption(x.id,x.renterName+' • '+owner.email+' • '+(x.returnDate||'No date')));}if([...renter.options].some(o=>o.value===oldRenter))renter.value=oldRenter;}else if(getSlotStatus(g,slot)==='available'){for(const x of owners.filter(x=>jdr10Free(x,slot,psnRentals)))a.append(psnOption(x.id,x.email));if([...a.options].some(o=>o.value===oldAccount))a.value=oldAccount;}}el('jdr10Credit').value='0';el('jdr10Amount').value=jdr10Config(g)[slot+'Price']||'';el('jdr10Proof').checked=false;if(upgrade)pickRenter();else {updateAmount();controls();}}
 function settings(){const x=jdr10Config(gameCache.get(el('jdr10Game').value));el('jdr10Enabled').checked=x.enabled;el('jdr10TEnabled').checked=x.trophyEnabled;el('jdr10NEnabled').checked=x.nonTrophyEnabled;el('jdr10TPrice').value=x.trophyPrice||'';el('jdr10NPrice').value=x.nonTrophyPrice||'';choices();}
 async function load(force=false){
  ready=false;controls();
  if(force){
   jdrFinderFailed=true;
   const [games,accounts,rentals]=await Promise.all([getDocsFromServer(collection(db,'games')),getDocsFromServer(collection(db,'psnAccounts')),getDocsFromServer(collection(db,'psnRentals'))]);
   gameCache=new Map(games.docs.map(d=>[d.id,d.data()]));psnAccounts=accounts.docs.map(d=>({...d.data(),id:d.id}));psnRentals=rentals.docs.map(d=>({...d.data(),id:d.id}));jdrFinderLoadedAt=new Date();jdrFinderFailed=false;
   await loadAdminGames(new Map([['games',Promise.resolve(games)]]));psnGameChoices();psnAccountChoices();psnRender();psnLibraryRender();renderPsnExpiryAlerts();v4RenderCalendar();if(jdrRentalsMounted)jdrGameRentalFilter();
  }
  if(!gameCache.size)throw Error('Games not loaded yet. Reopen after dashboard startup or click Refresh inventory.');
  const select=el('jdr10Game'),prev=select.value;select.replaceChildren(psnOption('','Select game'));
  for(const [id,g] of [...gameCache].sort((a,b)=>gameName(a[1]).localeCompare(gameName(b[1]))))select.append(psnOption(id,gameName(g)+(jdr10Config(g).enabled?' • SALE ON':'')));
  if([...select.options].some(o=>o.value===prev))select.value=prev;
  ready=true;settings();renderHistory();
  msg.textContent=(force?'Inventory refreshed from server.':'Using existing dashboard records (no new inventory reads).')+(inventoryReady()?' PSN last loaded '+jdrFinderLoadedAt.toLocaleString('en-PH',{timeZone:'Asia/Manila'})+' PH. Final sale still requires server verification.':' PSN records not ready; use Refresh inventory before recording a sale.');
 }
 el('jdr102Demo').addEventListener('toggle',()=>{const panel=el('jdr102Demo'),host=el('jdr102DemoBody');if(!panel.open||host.childElementCount)return;const card=document.createElement('div');card.className='psn-entry';psnLine(card,'strong','DEMO — Sample game • Trophy • ₱1,500');psnLine(card,'small','No actual buyer, sale, refund or inventory record.');appendRecovery(card,{status:'pending-return',amount:1500,recoveryReason:'Sample reason'},true);card.querySelector('details').open=true;host.append(card);});
 el('jdr10Open').onclick=()=>{openModal('jdr10Modal');act(()=>load(false));};
 el('jdr10Close').onclick=()=>{if(!busy)closeModal('jdr10Modal');};
 el('jdr10Refresh').onclick=()=>act(()=>load(true));
 el('jdr10Game').onchange=settings;el('jdr10Slot').onchange=choices;
 el('jdr10Account').onchange=()=>{el('jdr10Proof').checked=false;updateAmount();controls();};
 el('jdr10Mode').onchange=()=>{el('jdr10Buyer').value='';el('jdr10Note').value='';choices();};el('jdr10Renter').onchange=pickRenter;for(const id of ['jdr10Credit','jdr10Buyer','jdr10Amount','jdr10Note'])el(id).oninput=()=>{el('jdr10Proof').checked=false;updateAmount();};el('jdr10ClearSearch').onclick=()=>{el('jdr10Search').value='';renderHistory();};
 el('jdr10Search').oninput=renderHistory;
 el('jdr10HistoryLoad').onclick=()=>act(()=>fetchHistory(true));
 el('jdr10HistoryPrev').onclick=()=>{if(!busy&&pageIndex>0)showHistoryPage(pageIndex-1);};
 el('jdr10HistoryNext').onclick=()=>{if(busy||!historyLoaded)return;if(pageIndex<pages.length-1)showHistoryPage(pageIndex+1);else if(!historyEnd)act(()=>fetchHistory(false));};
 el('jdr10Save').onclick=()=>act(async()=>{guard();const id=el('jdr10Game').value;if(!id)throw Error('Select a game.');const enabled=el('jdr10Enabled').checked,trophyEnabled=el('jdr10TEnabled').checked,nonTrophyEnabled=el('jdr10NEnabled').checked;const trophyPrice=jdr10Money(el('jdr10TPrice').value||'0',true),nonTrophyPrice=jdr10Money(el('jdr10NPrice').value||'0',true);if(enabled&&(!trophyEnabled&&!nonTrophyEnabled||trophyEnabled&&!trophyPrice||nonTrophyEnabled&&!nonTrophyPrice))throw Error('Select at least one slot and set a positive price for each enabled slot.');const ref=doc(db,'games',id);await runTransaction(db,async tx=>{const g=await tx.get(ref);if(!g.exists())throw Error('Game missing.');if(enabled&&g.data().status==='upcoming')throw Error('Cannot enable sales for an upcoming game.');tx.update(ref,{permanentSale:{enabled,trophyEnabled,nonTrophyEnabled,trophyPrice,nonTrophyPrice},updatedAt:serverTimestamp()});});const updated={...gameCache.get(id),permanentSale:{enabled,trophyEnabled,nonTrophyEnabled,trophyPrice,nonTrophyPrice}};gameCache.set(id,updated);const opt=el('jdr10Game').selectedOptions[0];if(opt)opt.textContent=gameName(updated)+(enabled?' • SALE ON':'');settings();msg.textContent='✅ Game settings saved. Customer display follows the saved settings.';});
 el('jdr10SaleForm').onsubmit=e=>{e.preventDefault();act(async()=>{
  guard();if(!inventoryReady())throw Error('Refresh inventory before recording a sale.');const gameId=el('jdr10Game').value,slot=el('jdr10Slot').value,accountId=el('jdr10Account').value,buyerName=el('jdr10Buyer').value.trim(),paymentReference=el('jdr10Note').value.trim(),amount=jdr10Money(el('jdr10Amount').value);if(!gameId||!accountId||!['trophy','nonTrophy'].includes(slot)||!buyerName||buyerName.length>100||paymentReference.length>250||!el('jdr10Proof').checked)throw Error('Complete the buyer, account, slot, payment and verification fields.');
  const upgrade=upgrading(),rentalId=upgrade?el('jdr10Renter').value:'',displayRental=upgrade?psnRentals.find(r=>r.id===rentalId):null;const displayGame=gameCache.get(gameId),displayAccount=psnAccounts.find(a=>a.id===accountId),listPrice=jdr10Config(displayGame)[slot+'Price'],discount=upgrade?jdr10Money(el('jdr10Credit').value,true):0;if(upgrade&&(!jdr101bActiveRental(displayRental,displayAccount,slot,gameId,psnRentals)||displayRental.renterName!==buyerName||discount>=listPrice||Math.round(amount*100)!==Math.round(listPrice*100)-Math.round(discount*100)))throw Error('Check active renter, held deposit, and additional payment.');const saved=jdr10Config(displayGame);if(el('jdr10Enabled').checked!==saved.enabled||el('jdr10TEnabled').checked!==saved.trophyEnabled||el('jdr10NEnabled').checked!==saved.nonTrophyEnabled||Number(el('jdr10TPrice').value||0)!==saved.trophyPrice||Number(el('jdr10NPrice').value||0)!==saved.nonTrophyPrice)throw Error('Save changed game settings first.');if(!jdr10Offer(displayGame,slot)||!displayAccount||(!upgrade&&!jdr10Free(displayAccount,slot,psnRentals)))throw Error('Slot unavailable. Refresh records.');
  if(!await jdrConfirm(`${upgrade?'CONVERT EXISTING RENTAL':'Record PERMANENT SALE'}?\n\nGame: ${gameName(displayGame)}\nSlot: ${psnSlotLabel(slot)}\nPSN: ${displayAccount.email}\nBuyer: ${buyerName}\nAdditional / actual payment: ${money(amount)}${upgrade?'\nApproved discount: '+money(discount)+'\nOriginal rental payment remains unchanged. No return or automatic reward will be recorded.':''}\n\nThis slot will be locked from rentals and swaps. Release requires a separate verified recovery process; no automatic expiry. Confirm only after payment and actual access verification.`)){msg.textContent='Cancelled.';return;}
  const gr=doc(db,'games',gameId),ar=doc(db,'psnAccounts',accountId);const base=await getDocFromServer(gr);if(!base.exists())throw Error('Game missing.');
  // Read query membership AFTER baseline; every new rental and swap updates the game document.
  const [as,rs,ars]=await Promise.all([getDocsFromServer(query(collection(db,'psnAccounts'),where('gameIds','array-contains',gameId))),getDocsFromServer(query(collection(db,'psnRentals'),where('gameId','==',gameId))),getDocsFromServer(query(collection(db,'psnRentals'),where('accountId','==',accountId)))]);
  const duplicates=await getDocsFromServer(query(collection(db,'psnAccounts'),where('email','==',displayAccount.email)));if(duplicates.size!==1||duplicates.docs[0].id!==accountId)throw Error('PSN email is duplicated or changed. Review accounts first.');
  const ownerRefs=as.docs.map(d=>d.ref),rentalRefs=[...new Map([...rs.docs,...ars.docs].map(d=>[d.id,d.ref])).values()];if(!ownerRefs.some(x=>x.id===accountId))throw Error('Account no longer linked.');
  const saleRef=doc(collection(db,'permanentSales')),financeRef=doc(db,'adminFinanceTransactions','permanent_'+saleRef.id);
  const saleDate=todayISO();
  const historyRef=upgrade?doc(collection(db,'psnRentalHistory')):null;
  if(upgrade&&!rentalRefs.some(x=>x.id===rentalId))throw Error('Rental missing from fresh inventory. Refresh.');
  const committed=await runTransaction(db,async tx=>{
   const [g,sale,finance,...rest]=await Promise.all([tx.get(gr),tx.get(saleRef),tx.get(financeRef),...ownerRefs.map(x=>tx.get(x)),...rentalRefs.map(x=>tx.get(x))]);
   if(!g.exists()||sale.exists()||finance.exists()||jdr10Revision(g.data())!==jdr10Revision(base.data()))throw Error('Inventory or settings changed. Nothing saved; refresh and verify again.');
   const gd=g.data();if(!jdr10Offer(gd,slot)||jdr10Config(gd)[slot+'Price']!==jdr10Config(displayGame)[slot+'Price']||(!upgrade&&getSlotStatus(gd,slot)!=='available'))throw Error('Offer or public slot status changed. Refresh customer availability and verify first.');
   const owners=rest.slice(0,ownerRefs.length).filter(d=>d.exists()).map(d=>({...d.data(),id:d.id})),rentals=rest.slice(ownerRefs.length).filter(d=>d.exists()).map(d=>({...d.data(),id:d.id}));const account=owners.find(a=>a.id===accountId);if(!account||account.email!==displayAccount.email||account.gameIds?.length!==1||account.gameIds[0]!==gameId||(!upgrade&&!jdr10Free(account,slot,rentals)))throw Error('Account or slot changed, already rented or permanently sold.');
   const liveRental=upgrade?rentals.find(r=>r.id===rentalId):null;if(upgrade&&(!jdr101bActiveRental(liveRental,account,slot,gameId,rentals)||jdr90RentalFingerprint(liveRental)!==jdr90RentalFingerprint(displayRental)||liveRental.renterName!==buyerName))throw Error('Rental, deposit, buyer or slot changed. Refresh and verify.');
   const closePatch=upgrade?{status:'returned',permanentSaleId:saleRef.id,closureType:'permanent-conversion',convertedAt:serverTimestamp(),updatedAt:serverTimestamp()}:null;const projectedRentals=upgrade?rentals.map(r=>r.id===rentalId?{...r,...closePatch}:r):rentals;
   const locks={...(account.permanentSlots||{}),[slot]:saleRef.id};const projected=owners.map(a=>a.id===accountId?{...a,permanentSlots:locks}:a);const pub=jdrPublicSlotFromRentals(gameId,slot,projected,projectedRentals);if(!pub)throw Error('Cannot verify inventory.');
   tx.update(ar,{permanentSlots:locks,updatedAt:serverTimestamp()});
   const saleData={accountId,gameId,gameName:gameName(gd),slot,email:account.email,buyerName,amount,paymentReference,saleDate,status:'sold',financeId:financeRef.id,createdAt:serverTimestamp(),createdBy:ADMIN_UID,...(upgrade?{rentalId,listPrice,discount}:{})};tx.set(saleRef,saleData);
   const financeData={type:'income',category:'Permanent sale',date:saleDate,amount,description:`${buyerName} — ${gameName(gd)} — ${psnSlotLabel(slot)} — ${upgrade?'Rental upgrade':'Permanent sale'}`,reference:financeRef.id,permanentSaleId:saleRef.id,accountId,gameId,slot,createdAt:serverTimestamp(),createdBy:ADMIN_UID};tx.set(financeRef,financeData);
   if(upgrade){tx.update(doc(db,'psnRentals',rentalId),closePatch);tx.set(historyRef,{action:'Converted to Permanent',rentalId,accountId,gameId,gameName:gameName(gd),slot,renterName:buyerName,email:account.email,details:'Permanent sale '+saleRef.id+' • Additional payment '+money(amount)+' • Original rental retained',createdAt:serverTimestamp()});if(liveRental.memberUid)jdr85History(tx,liveRental.memberUid,rentalId,{...liveRental,status:'Converted to Permanent'});}
   const patch={...jdr10PublicFields(slot,pub),status:derivedGameStatus(slot==='trophy'?pub.status:getSlotStatus(gd,'trophy'),slot==='nonTrophy'?pub.status:getSlotStatus(gd,'nonTrophy'),gd.status),updatedAt:serverTimestamp()};tx.update(gr,patch);return {account:{...account,permanentSlots:locks},game:{...gd,...patch},closed:upgrade?{...liveRental,...closePatch}:null};
  });
  // Payment and lock already committed. Refresh errors must never suggest repeating a sale.
  el('jdr10Buyer').value='';el('jdr10Note').value='';el('jdr10Proof').checked=false;ready=false;
  try{pages=[];records=[];recoveryCache.clear();pageIndex=-1;historyLoaded=false;historyEnd=false;renderHistory();psnAccounts=psnAccounts.map(a=>a.id===accountId?committed.account:a);if(committed.closed)psnRentals=psnRentals.map(r=>r.id===rentalId?committed.closed:r);gameCache.set(gameId,committed.game);const docs=[...gameCache].map(([id,data])=>({id,data:()=>data}));await loadAdminGames(new Map([['games',Promise.resolve({size:docs.length,forEach:fn=>docs.forEach(fn)})]]));psnRender();psnLibraryRender();renderPsnExpiryAlerts();v4RenderCalendar();if(jdrRentalsMounted)jdrGameRentalFilter();$('v4FinanceStatus').textContent='New permanent sale recorded. Refresh Finances for updated totals.';await load(false);msg.textContent='✅ '+(upgrade?'Rental converted':'Permanent sale saved')+'. Sale ID: '+saleRef.id+'. History and Finances refresh on demand.';}catch(err){msg.textContent='✅ Sale saved (ID '+saleRef.id+'). Local refresh failed: '+err.message+'. Do not record it again.';}
 });};
 controls();
}

// V10.7 — one published VIP campaign; admin-confirmed, one redemption per member per campaign.
const jdr107CampaignRef=doc(db,'vipCampaignPublic','current');
const jdr107Ranks=['Bronze','Silver','Gold','Platinum','Legendary'];
const jdr107Tier=n=>n>=10000?4:n>=5000?3:n>=2500?2:n>=1000?1:0;
const jdr107Guard=()=>{if(auth.currentUser?.uid!==ADMIN_UID)throw Error('Admin only.');};
const jdr107Active=p=>!!p&&p.enabled===true&&p.start<=jdr94Today()&&p.end>=jdr94Today();
const jdr107ValidDate=s=>/^\d{4}-\d{2}-\d{2}$/.test(s)&&!Number.isNaN(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s;
let jdr107Loaded=false,jdr107Current=null,jdr107Busy=false,jdr107Cursor=null;
function jdr107Status(t){$('jdr107Status').textContent=t;}
function jdr107Paint(){const p=jdr107Current; $('jdr107Current').textContent=!p?'No campaign published.':`${p.title} · ${money(p.amount)} OFF · ${jdr107Ranks[p.minTier]} & above · ${p.start} – ${p.end} (PH) · ${p.enabled?(jdr107Active(p)?'ACTIVE':p.start>jdr94Today()?'SCHEDULED':'EXPIRED'):'PAUSED'} · ID: ${p.id}`; $('jdr107Toggle').textContent=p?.enabled?'Pause campaign':'Resume campaign';$('jdr107Toggle').disabled=!jdr107Loaded||!p||jdr107Busy; $('jdr107Publish').disabled=!jdr107Loaded||jdr107Busy;$('jdr1071Archive').disabled=!jdr107Loaded||!p||jdr107Busy;$('jdr1071Delete').disabled=!jdr107Loaded||!p||p.enabled||jdr107Busy;}
async function jdr107Run(fn){if(jdr107Busy)return;jdr107Busy=true;jdr107Paint();try{jdr107Guard();await fn();}catch(e){jdr107Status(e.message||'Action failed.');}finally{jdr107Busy=false;jdr107Paint();}}
async function jdr107Load(){const s=await getDocFromServer(jdr107CampaignRef);jdr107Current=s.exists()?s.data():null;jdr107Loaded=true;jdr107Status('Campaign loaded.');}
function jdr107Version(p){return p?`${p.id}:${p.revision}`:'none';}
async function jdr107Publish(){if(!jdr107Loaded)throw Error('Load current campaign first.');const title=$('jdr107Title').value.trim(),amount=Number($('jdr107Amount').value),minTier=Number($('jdr107Tier').value),start=$('jdr107Start').value,end=$('jdr107End').value,terms=$('jdr107Terms').value.trim();if(!title||title.length>90||!Number.isSafeInteger(amount)||amount<1||amount>10000||![1,2,3,4].includes(minTier)||!jdr107ValidDate(start)||!jdr107ValidDate(end)||start>end||end<jdr94Today()||!terms||terms.length>600)throw Error('Enter a title, whole-peso amount, eligible tier, valid dates and clear terms.');const old=jdr107Version(jdr107Current);if(!await jdrConfirm(`Publish NEW VIP campaign: ${title}, ${money(amount)} OFF? This replaces the current public campaign and starts a new one-use allowance. The previous campaign will be archived. Existing claim records remain.`))return;const id=doc(collection(db,'vipCampaignClaims')).id;const p={id,revision:1,title,amount,minTier,start,end,terms,enabled:true,createdAt:serverTimestamp(),updatedAt:serverTimestamp()};await runTransaction(db,async tx=>{jdr107Guard();const s=await tx.get(jdr107CampaignRef);if(jdr107Version(s.data())!==old)throw Error('Campaign changed. Reload first.');if(s.exists())jdr1071ArchiveIn(tx,s.data(),'replaced');tx.set(jdr107CampaignRef,p);});jdr107Current={...p};jdr107Status('Published. Customers can check the offer.');$('jdr107Form').reset();$('jdr1071History').replaceChildren();$('jdr1071More').disabled=true;jdr1071Cursor=null;}
async function jdr107Toggle(){const p=jdr107Current;if(!p)throw Error('No campaign.');if(!p.enabled&&p.end<jdr94Today())throw Error('Campaign expired. Publish a new one.');if(!await jdrConfirm(p.enabled?'Pause this VIP campaign?':'Resume this VIP campaign?'))return;await runTransaction(db,async tx=>{jdr107Guard();const s=await tx.get(jdr107CampaignRef);if(jdr107Version(s.data())!==jdr107Version(p))throw Error('Campaign changed. Reload first.');tx.update(jdr107CampaignRef,{enabled:!p.enabled,revision:p.revision+1,updatedAt:serverTimestamp()});});jdr107Current={...p,enabled:!p.enabled,revision:p.revision+1};jdr107Status(p.enabled?'Campaign paused.':'Campaign resumed.');}
async function jdr107Claim(uid,name){jdr107Guard();const cs=await getDocFromServer(jdr107CampaignRef),p=cs.data();if(!jdr107Active(p))throw Error('No active VIP campaign.');const rr=doc(db,'memberRewards',uid),cr=doc(db,'vipCampaignClaims',p.id+'_'+uid);const [rs,old]=await Promise.all([getDocFromServer(rr),getDocFromServer(cr)]);const r=rs.data();if(old.exists())throw Error('This member already claimed this campaign.');if(r?.status!=='active'||jdr107Tier(Number(r.lifetimePoints||0))<p.minTier)throw Error('Member is not eligible for this campaign.');const v=await jdr902Form('Record VIP discount redemption',`${name} · ${p.title} · ${money(p.amount)} OFF. ${p.terms}`,[{key:'reason',label:'Verified rental/payment reference and approval note',type:'textarea'}],v=>{const reason=v.reason.trim();if(!reason||reason.length>500)throw Error('Enter a reference (max 500 characters).');return reason;},'Review claim');if(!v)return;if(!await jdrConfirm(`Record ${money(p.amount)} VIP discount for ${name}? Apply manually only once to the agreed rental, subject to the campaign terms. This does not deduct reward points or modify payments.`))return;await runTransaction(db,async tx=>{jdr107Guard();const [a,b,c]=await Promise.all([tx.get(jdr107CampaignRef),tx.get(rr),tx.get(cr)]);const q=a.data(),m=b.data();if(!jdr107Active(q)||jdr107Version(q)!==jdr107Version(p))throw Error('Campaign changed or ended. Reopen.');if(m?.status!=='active'||jdr107Tier(Number(m.lifetimePoints||0))<q.minTier)throw Error('Member no longer eligible.');if(c.exists())throw Error('Already claimed. No duplicate discount.');tx.set(cr,{campaignId:q.id,title:q.title,amount:q.amount,memberUid:uid,memberName:String(name||'Member').slice(0,150),reason:v,status:'redeemed',createdAt:serverTimestamp(),actor:ADMIN_UID});});jdrNotice('VIP claim recorded. Apply the agreed discount only once.');}
async function jdr107History(next){if(!next)jdr107Cursor=null;const constraints=[orderBy('createdAt','desc')];if(jdr107Cursor)constraints.push(startAfter(jdr107Cursor));constraints.push(limit(25));const snap=await getDocsFromServer(query(collection(db,'vipCampaignClaims'),...constraints));const list=$('jdr107History');if(!next)list.replaceChildren();for(const d of snap.docs){const x=d.data(),row=document.createElement('div');row.className='psn-entry';psnLine(row,'strong',`${x.memberName} · ${money(x.amount)} OFF`);psnLine(row,'small',`${x.title} · ${x.campaignId} · ${x.createdAt?.toDate?.().toLocaleString('en-PH',{timeZone:'Asia/Manila'})||'Pending timestamp'}`);psnLine(row,'small',x.reason||'');list.append(row);}if(!list.children.length)psnLine(list,'p','No recorded VIP claims.');if(snap.docs.length)jdr107Cursor=snap.docs.at(-1);$('jdr107More').disabled=snap.size<25;jdr107Status('Claim history loaded.');}
(function(){const section=$('jdr107Panel');if(!section)return;$('jdr107Load').onclick=()=>jdr107Run(jdr107Load);$('jdr107Form').onsubmit=e=>{e.preventDefault();jdr107Run(jdr107Publish);};$('jdr107Toggle').onclick=()=>jdr107Run(jdr107Toggle);$('jdr107HistoryLoad').onclick=()=>jdr107Run(()=>jdr107History(false));$('jdr107More').onclick=()=>jdr107Run(()=>jdr107History(true));onAuthStateChanged(auth,()=>{jdr107Loaded=false;jdr107Current=null;jdr107Cursor=null;$('jdr107History').replaceChildren();$('jdr107More').disabled=true;jdr107Paint();});jdr107Paint();})();

// V10.7.1 — archive, safe deletion and on-demand history.
function jdr1071ArchiveIn(tx,p,reason){tx.set(doc(db,'vipCampaignArchive',p.id),{campaign:p,archiveReason:reason,archivedAt:serverTimestamp(),archivedBy:ADMIN_UID});}
let jdr1071Cursor=null;
async function jdr1071Remove(archive){
 const p=jdr107Current;if(!jdr107Loaded||!p)throw Error('Load current campaign first.');
 if(!archive&&p.enabled)throw Error('Pause the campaign before deleting.');
 if(!await jdrConfirm(archive?'Archive '+p.title+'? This removes the public offer and preserves all campaign details and claims.':'Permanently delete '+p.title+'? Only a paused campaign with zero recorded claims can be deleted.'))return;
 if(!archive){const claims=await getDocsFromServer(query(collection(db,'vipCampaignClaims'),where('campaignId','==',p.id),limit(1)));if(!claims.empty)throw Error('This campaign has recorded claims. Archive it instead.');}
 await runTransaction(db,async tx=>{jdr107Guard();const s=await tx.get(jdr107CampaignRef);if(!s.exists()||jdr107Version(s.data())!==jdr107Version(p))throw Error('Campaign changed. Reload first.');if(!archive&&s.data().enabled)throw Error('Pause campaign first.');if(archive)jdr1071ArchiveIn(tx,s.data(),'archived');tx.delete(jdr107CampaignRef);});
 jdr107Current=null;jdr107Status(archive?'Campaign archived. Existing claims are preserved.':'Unused campaign deleted.');$('jdr1071History').replaceChildren();$('jdr1071More').disabled=true;jdr1071Cursor=null;
}
async function jdr1071Count(id,out,button){button.disabled=true;try{jdr107Guard();const s=await getCountFromServer(query(collection(db,'vipCampaignClaims'),where('campaignId','==',id)));out.textContent=s.data().count+' recorded claim(s)';}catch(e){out.textContent=e.message||'Unable to count claims.';}finally{button.disabled=false;}}
async function jdr1071History(next){
 if(!next)jdr1071Cursor=null;const args=[orderBy('archivedAt','desc')];if(jdr1071Cursor)args.push(startAfter(jdr1071Cursor));args.push(limit(15));const s=await getDocsFromServer(query(collection(db,'vipCampaignArchive'),...args));const host=$('jdr1071History');if(!next)host.replaceChildren();
 for(const d of s.docs){const x=d.data(),p=x.campaign||{},row=document.createElement('div');row.className='psn-entry';psnLine(row,'strong',`${p.title} · ${money(p.amount)} OFF`);psnLine(row,'small',`${jdr107Ranks[p.minTier]} & above · ${p.start} – ${p.end} · ${x.archiveReason==='replaced'?'Replaced':'Archived'}`);psnLine(row,'small',p.terms||'');const out=psnLine(row,'small','Claim count not loaded');const b=document.createElement('button');b.type='button';b.textContent='Check claim count';b.onclick=()=>jdr1071Count(d.id,out,b);row.append(b);host.append(row);}
 if(!host.children.length)psnLine(host,'p','No archived campaigns yet.');if(s.docs.length)jdr1071Cursor=s.docs.at(-1);$('jdr1071More').disabled=s.size<15;jdr107Status('Promotion history loaded.');
}
$('jdr1071Archive').onclick=()=>jdr107Run(()=>jdr1071Remove(true));$('jdr1071Delete').onclick=()=>jdr107Run(()=>jdr1071Remove(false));$('jdr1071HistoryLoad').onclick=()=>jdr107Run(()=>jdr1071History(false));$('jdr1071More').onclick=()=>jdr107Run(()=>jdr1071History(true));onAuthStateChanged(auth,()=>{jdr1071Cursor=null;$('jdr1071History').replaceChildren();$('jdr1071More').disabled=true;});
// V10.10 private reward voucher manager — explicit on-demand lookup, no listeners.
async function jdr110AdminVoucher(uid){
 if(auth.currentUser?.uid!==ADMIN_UID)throw Error('Admin only');
 const s=await getDocFromServer(doc(db,'memberRewardVouchers',uid)),v=s.data();
 if(!s.exists()||!['active','used'].includes(v.status)){jdrNotice('No available or used reward voucher on the current record.');return;}
 jdrNotice(`${v.code} · ₱${v.cost/4} · ${v.status==='active'?'Available — no expiration':'Used — cannot be reused'}${v.rentalId?'\nRental ID: '+v.rentalId:''}`, 'Reward voucher');
}
async function jdr114AdminHistory(uid){
 if(auth.currentUser?.uid!==ADMIN_UID)throw Error('Admin only');
 const [cur,snap]=await Promise.all([getDocFromServer(doc(db,'memberRewardVouchers',uid)),getDocs(query(collection(db,'memberRewardVoucherHistory',uid,'records'),orderBy('usedAt','desc'),limit(20)))]);
 if(auth.currentUser?.uid!==ADMIN_UID)return;
 const rows=snap.docs.map(d=>({...d.data(),status:'used'})),v=cur.data();
 if(v&&['active','used'].includes(v.status)&&!rows.some(x=>x.code===v.code))rows.unshift(v);
 const fmt=x=>x?.toDate?.()?.toLocaleString('en-PH',{timeZone:'Asia/Manila'})||'Date unavailable';
 jdrNotice(rows.length?rows.map(x=>`${x.status==='active'?'Available':'Used'} · ₱${x.cost/4} · ${x.cost} points\n${x.code}${x.status==='used'?'\n'+(x.gameName||'Rental')+' · '+fmt(x.usedAt)+' PHT · '+(x.rentalId||''):''}`).join('\n\n'):'No available or used vouchers.','Voucher history · latest 20 uses');
}

// V10.10.3 — automatic new-rental pricing. No additional Firestore reads.
// State is initialized after existing module setup; early calls safely return.
var jdr111State={context:null,key:null,verified:null,seq:0};
function jdr111Cents(raw){
 if(raw===null||raw===undefined||String(raw).trim()==='')return null;
 const n=Number(raw),c=Math.round(n*100);
 return Number.isFinite(n)&&n>0&&n<=100000000&&Math.abs(n*100-c)<1e-5?c:null;
}
function jdr111CatalogCents(game,plan,slot){
 if(!game||!['trophy','nonTrophy'].includes(slot))return null;
 const prefix={weekly:'weekly',fortnight:'twoWeeks',single:'singleMonthly',unli:'monthly'}[plan];
 if(!prefix)return null;
 // Match JDigitalsRental customer pricing, including its shared fixed UNLI rate.
 if(plan==='unli')return 85000;
 const suffix=slot==='trophy'?'Trophy':'NonTrophy';
 const prices=getPrices(game);
 if(plan==='weekly'&&slot==='trophy'&&game.weeklyTrophy==null&&!(Number(game.weekly)>0))return 35000;
 return jdr111Cents(prices[prefix+suffix]);
}
function jdr111Peso(c){return c===null?'—':'₱'+(c/100).toFixed(2);}
function jdr111Invalidate(){
 if(!jdr111State)return;
 jdr111State.verified=null;jdr111State.seq++;
 $('jdr110AdminNoStack').checked=false;
 $('jdr110AdminResult').textContent='';
}
function jdr111Refresh(){
 if(!jdr111State||!$('jdr111PriceBox'))return;
 const box=$('jdr111PriceBox'),manual=$('jdr111Manual'),grossInput=$('jdr110AdminGross'),amount=$('jdrNewRentalAmount'),summary=$('jdr111PriceSummary');
 const edit=$('psnRentalEditId').value, game=$('psnRentalGame').value,plan=$('jdrSwapPlan').value,slot=$('psnRentalSlot').value,account=$('psnRentalAccount').value,uid=$('jdr85Member')?.value||'',code=$('jdr110AdminCode').value.trim();
 box.hidden=!!edit;
 const context=JSON.stringify([edit,game,plan,slot]);
 if(context!==jdr111State.context){jdr111State.context=context;manual.checked=false;jdr111Invalidate();}
 if(edit){grossInput.value='';amount.value='';return;}
 const catalog=jdr111CatalogCents(gameCache.get(game),plan,slot);
 grossInput.readOnly=!manual.checked;
 if(!manual.checked)grossInput.value=catalog===null?'':(catalog/100).toFixed(2);
 const gross=game&&plan&&slot?jdr111Cents(grossInput.value):null;
 const key=JSON.stringify([context,account,uid,code,manual.checked,gross]);
 if(key!==jdr111State.key){jdr111State.key=key;jdr111Invalidate();}
 let discount=0,net=gross;
 if(code){
  const v=jdr111State.verified;
  if(jdr111State.verified?.key===key&&gross>jdr111State.verified.discount){discount=jdr111State.verified.discount;net=gross-discount;}
  else net=null;
 }
 amount.value=net===null?'':(net/100).toFixed(2);
 summary.textContent=gross===null?'Choose a game, plan and slot with a valid price.':`Original: ${jdr111Peso(gross)}  ·  Voucher: ${code&&net===null?'pending verification':jdr111Peso(discount)}\nRental amount due: ${jdr111Peso(net)} (deposit separate)`;
 if($('jdr94Box'))jdr94Paint(null,'');
 return {key,gross,net,manual:manual.checked,uid,code};
}
function jdr111SaveSelection(){
 const p=jdr111Refresh();
 if(!p||p.gross===null||p.net===null||p.net<=0)throw Error('Select a valid rental price. Check or remove any entered voucher before saving.');
 if(p.code&&jdr111State.verified?.key!==p.key)throw Error('Check the voucher again.');
 return p;
}
// Preview only; final use is revalidated in the existing atomic rental transaction.
$('jdr110AdminCheck').addEventListener('click',async()=>{
 const b=$('jdr110AdminCheck'),out=$('jdr110AdminResult');
 if(auth.currentUser?.uid!==ADMIN_UID||b.disabled)return;
 jdr111Invalidate();const p=jdr111Refresh();
 if(!p||!p.uid||!/^JDR-[A-Za-z0-9]{20}$/.test(p.code)||p.gross===null){out.textContent='Select a game, plan, slot and linked member; enter a valid voucher code.';return;}
 const {uid,code,gross,key}=p,seq=jdr111State.seq;
 b.disabled=true;out.textContent='Checking…';
 try{
  const [v,m]=await Promise.all([getDocFromServer(doc(db,'memberRewardVouchers',uid)),getDocFromServer(doc(db,'memberRewards',uid))]);
  if(jdr111Refresh()?.key!==key||jdr111State.seq!==seq){out.textContent='Selection changed — check again.';return;}
  const x=v.data();
  if(m.data()?.status!=='active'||!x||x.uid!==uid||x.code!==code||x.status!=='active'||!x.createdAt?.toMillis||![100,200,400,800].includes(x.cost)||gross<=x.cost*25)throw Error('Voucher not eligible for this rental.');
  jdr111State.verified={key,discount:x.cost*25};
  jdr111Refresh();out.textContent=`Valid when checked: ₱${x.cost/4} discount. Rental fee after discount: ${jdr111Peso(gross-x.cost*25)}. Confirm actual receipt before Save.`;
 }catch(e){if(jdr111State.seq===seq){jdr111Invalidate();jdr111Refresh();out.textContent=e.message;}}finally{b.disabled=false;}
});
for(const id of ['jdr85Member','jdr110AdminCode','jdr110AdminGross','jdr111Manual','jdrSwapPlan','psnRentalGame','psnRentalAccount','psnRentalSlot']){
 for(const event of ['input','change'])$(id)?.addEventListener(event,()=>jdr111Refresh());
}
$('psnRentalForm').addEventListener('reset',()=>{jdr111Invalidate();jdr111State.context=null;setTimeout(jdr111Refresh,0);});
jdr111Refresh();

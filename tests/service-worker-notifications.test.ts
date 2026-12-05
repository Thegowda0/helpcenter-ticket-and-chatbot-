import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe,expect,it,vi } from "vitest";

function serviceWorkerHarness(windows:unknown[]=[]){
 const handlers:Record<string,(event:any)=>void>={};
 const shown=vi.fn(async(_title:string,_options:unknown)=>{});
 const opened=vi.fn(async(_url:string)=>{});
 const self={
  location:{origin:"https://help.example.test"},
  Notification:{permission:"granted"},
  registration:{showNotification:shown},
  clients:{matchAll:async()=>windows,openWindow:opened},
  addEventListener:(type:string,handler:(event:any)=>void)=>{handlers[type]=handler;}
 };
 const source=readFileSync(new URL("../public/sw.js",import.meta.url),"utf8");
 runInNewContext(source,{self,URL,MessageChannel,setTimeout,console});
 return {handlers,shown,opened};
}

describe("service-worker push fallback",()=>{
 it("still displays a push when every open tab belongs to another account",async()=>{
  const foreignTab={postMessage:(_message:unknown,ports:MessagePort[])=>ports[0].postMessage({handled:false,ignore:true})};
  const h=serviceWorkerHarness([foreignTab]);
  let work:Promise<void>|undefined;
  h.handlers.push({data:{json:()=>({title:"HelpCenter",tag:"event-1",url:"/agent.html?ticket=t1",recipientPrincipalId:"agent-1"})},waitUntil:(promise:Promise<void>)=>{work=promise;}});
  await work;
  expect(h.shown).toHaveBeenCalledOnce();
  expect(h.shown.mock.calls[0][1]).toMatchObject({tag:"event-1",data:{url:"/agent.html?ticket=t1"}});
 });

 it.each(["//attacker.example/path","https://attacker.example/path","/\\\\attacker.example/path"])("replaces an external notification destination with the local home page: %s",async(url)=>{
  const h=serviceWorkerHarness();
  let work:Promise<void>|undefined;
  h.handlers.push({data:{json:()=>({title:"HelpCenter",tag:"event-2",url})},waitUntil:(promise:Promise<void>)=>{work=promise;}});
  await work;
  expect(h.shown.mock.calls[0][1]).toMatchObject({data:{url:"/"}});
 });

 it("opens only a same-origin destination when a notification is clicked",async()=>{
  const h=serviceWorkerHarness();
  let work:Promise<void>|undefined;
  h.handlers.notificationclick({notification:{data:{url:"//attacker.example/path"},close:vi.fn()},waitUntil:(promise:Promise<void>)=>{work=promise;}});
  await work;
  expect(h.opened).toHaveBeenCalledWith("https://help.example.test/");
 });
});

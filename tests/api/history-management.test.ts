import { expect, it, vi } from "vitest";
import { createHistoryChangeHandler, createPlanningHistoryHandler } from "../../app/server/http/planning-history-route";
import { PlanningConflictError } from "../../app/server/planning/service";
import { UnauthenticatedError } from "../../app/server/auth/session";

function setup() {
  const service = { change: vi.fn().mockResolvedValue(undefined), list: vi.fn().mockResolvedValue({goals:[],nextOffset:null,current:null}), load: vi.fn(), work: vi.fn() };
  const deps = { requireUser: vi.fn().mockResolvedValue({id:"owner"}), configuredOrigin: () => "https://arc.example",
    createService: () => service, rateLimiter: {reserve: vi.fn().mockResolvedValue({allowed:true})}, recordEvent: vi.fn() };
  return { service, deps, get: createPlanningHistoryHandler(deps), post: createHistoryChangeHandler(deps) };
}
const url = "https://arc.example/api/planning/history";
const goal = {id:"archive",version:111};
const change = {action:"rename",goal,name:"  My path  "};
const send = (data: unknown, origin = "https://arc.example", site = "same-origin") =>
  new Request(url,{method:"POST",headers:{"Content-Type":"application/json",origin,"sec-fetch-site":site},body:JSON.stringify(data)});

it("uses only the signed-in owner, validates input and origin, and emits no private names",async()=>{
  const {service,deps,post}=setup();
  for (const req of [send(change,"https://different.example"), send(change,undefined,"cross-site"),
    ...[{...change,ownerId:"elsewhere"},{...change,name:"   "},{...change,name:"line\nbreak"},{...change,name:"x".repeat(81)},
      {action:"delete",goals:[goal]}, {action:"trash",goals:[]},{action:"trash",goals:[goal,goal]},
      {action:"trash",goals:Array.from({length:21},(_,i)=>({...goal,id:String(i)}))},
      {action:"activate",goal}, {action:"restore",goals:[goal],padding:"x".repeat(35000)}].map(x=>send(x))]) {
    expect((await post(req)).status).toBe(400);
  }
  expect(service.change).not.toHaveBeenCalled();
  const response=await post(send(change));
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toContain("no-store");
  expect(await response.json()).toEqual({ok:true});
  expect(service.change).toHaveBeenCalledExactlyOnceWith("owner",{...change,name:"My path"});
  expect(JSON.stringify(deps.recordEvent.mock.calls)).not.toContain("My path");
  service.change.mockRejectedValueOnce(new PlanningConflictError());
  expect((await post(send(change))).status).toBe(409);
  deps.requireUser.mockRejectedValue(new UnauthenticatedError());
  expect((await post(send(change))).status).toBe(401);
  expect(service.change).toHaveBeenCalledTimes(2);
});
it("validates view and pagination while keeping the old read contract",async()=>{
  const {service,get}=setup();
  for (const suffix of ["?view=trash&goal=old","?view=trash&view=work","?view=unknown","?work=x&goal=y","?work=x&offset=-1"]) {
    expect((await get(new Request(url+suffix))).status).toBe(400);
  }
  for (const view of ["plans","trash","work"]) {
    expect((await get(new Request(url+"?view="+view+"&offset=20"))).status).toBe(200);
    expect(service.list).toHaveBeenLastCalledWith("owner",20,view);
  }
  service.work.mockResolvedValue({items:[],nextOffset:null});
  expect((await get(new Request(url+"?work=old&offset=20"))).status).toBe(200);
  expect(service.work).toHaveBeenCalledWith("owner","old",20);
});

import { act, cleanup, fireEvent, render, screen, within, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { PlanHistory } from "../../app/components/workspace/plan-history";
import { ArcApiError } from "../../app/lib/cloud-client";

const goal={id:"archive",version:77,roleId:"UX Designer",weeklyMinutes:240,targetWeeks:12,createdAt:1000,hasWorkspace:true,hasResearchSource:true,progress:{completedUnits:2,totalUnits:9}};
const second={...goal,id:"other",roleId:"Analyst",hasWorkspace:false,hasResearchSource:false,progress:null};
const current={id:"active",version:90,roleId:"Engineer"};
function setup(trash=false){
  window.history.replaceState(null,"",trash?"/history?view=trash":"/history");
  const client={list:vi.fn().mockResolvedValue({goals:trash?[{...goal,expiresAt:Date.now()+86400000}]:[goal,second],current,nextOffset:null}),
    load:vi.fn(),work:vi.fn(),change:vi.fn().mockResolvedValue(undefined)};
  const page=render(<PlanHistory ownerId="learner" client={client}/>);
  return {client,...page};
}
afterEach(()=>{cleanup();window.history.replaceState(null,"","/");sessionStorage.clear();vi.restoreAllMocks();});
it("renames only the chosen plan and refreshes saved labels",async()=>{
  const {client}=setup();
  fireEvent.click(await screen.findByRole("button",{name:"Rename UX Designer"}));
  const input=screen.getByRole("textbox",{name:"Plan name"});
  fireEvent.change(input,{target:{value:" "}});
  expect(screen.getByRole("button",{name:"Save name"})).toBeDisabled();
  fireEvent.change(input,{target:{value:"  Portfolio  "}});
  client.list.mockResolvedValue({goals:[{...goal,name:"Portfolio"}],current,nextOffset:null});
  fireEvent.click(screen.getByRole("button",{name:"Save name"}));
  expect(await screen.findByRole("button",{name:"View Portfolio"})).toBeVisible();
  expect(client.change.mock.calls[0][0]).toEqual({action:"rename",goal:{id:"archive",version:77},name:"Portfolio"});
});
it("requires confirmation, allows cancel, selects only the current page and drops stale selections",async()=>{
  const {client}=setup();
  const all=await screen.findByRole("checkbox",{name:"Select all on this page"});
  fireEvent.click(all);
  expect(screen.queryByRole("checkbox",{name:/Engineer/})).toBeNull();
  fireEvent.click(screen.getByRole("button",{name:/Move to trash \(2\)/}));
  expect(screen.getByRole("dialog")).toHaveTextContent("30 days");
  fireEvent.click(screen.getByRole("button",{name:"Cancel"}));
  expect(client.change).not.toHaveBeenCalled();
  client.change.mockRejectedValueOnce(new ArcApiError(409,"CONFLICT","Changed","id"));
  fireEvent.click(screen.getByRole("button",{name:/Move to trash \(2\)/}));
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button",{name:"Move to trash"}));
  expect(await screen.findByRole("alert")).toHaveTextContent(/changed/i);
  expect(client.change.mock.calls[0][0].goals).toEqual([{id:"archive",version:77},{id:"other",version:77}]);
  await waitFor(()=>expect(screen.getByRole("checkbox",{name:"Select all on this page"})).not.toBeChecked());
});
it("only allows plans with confirmed research provenance to become current", async () => {
  const sample = { ...goal, roleId: "ai-native-full-stack-engineer", hasResearchSource: false };
  const sameRole = { ...sample, id: "researched", hasResearchSource: true };
  const unknown = { ...goal, id: "unconfirmed", hasResearchSource: undefined };
  const client = { list: vi.fn().mockResolvedValue({ goals: [sample, sameRole, unknown], current, nextOffset: null }),
    load: vi.fn(), change: vi.fn() };
  render(<PlanHistory ownerId="learner" client={client} />);
  const activate = await screen.findByRole("button", { name: "Make current AI-Native Full-Stack Engineer" });
  expect(screen.getAllByRole("button", { name: /^Make current/ })).toHaveLength(1);
  expect(screen.getByRole("button", { name: "View Saved plan" })).toBeInTheDocument();
  fireEvent.click(activate);
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Make current" }));
  await waitFor(() => expect(client.change).toHaveBeenCalledOnce());
  expect(client.change.mock.calls[0][0].goal.id).toBe("researched");
});
it("previews the current plan before activation and never offers an empty workspace",async()=>{
  const {client}=setup();
  fireEvent.click(await screen.findByRole("button",{name:"Make current UX Designer"}));
  const dialog=screen.getByRole("dialog");
  expect(dialog).toHaveTextContent("Engineer");
  expect(dialog).toHaveTextContent("UX Designer");
  expect(screen.queryByRole("button",{name:"Make current Analyst"})).toBeNull();
  fireEvent.click(within(dialog).getByRole("button",{name:"Make current"}));
  await waitFor(()=>expect(client.change).toHaveBeenCalledTimes(1));
  expect(client.change.mock.calls[0][0]).toEqual({action:"activate",goal:{id:"archive",version:77},current:{id:"active",version:90}});
  expect(await screen.findByRole("link",{name:"Open current path"})).toHaveAttribute("href","/path");
});
it.each(["restore","delete"])("only offers %s for valid trash selection",async action=>{
  const {client}=setup(true);
  fireEvent.click(await screen.findByRole("checkbox",{name:"Select UX Designer"}));
  expect(screen.queryByRole("button",{name:/Make current/})).toBeNull();
  const text=action==="restore"?"Restore":"Delete forever";
  fireEvent.click(screen.getByRole("button",{name:text+" (1)"}));
  const dialog=screen.getByRole("dialog");
  const button=within(dialog).getByRole("button",{name:text});
  if(action==="delete"){
    expect(button).toBeDisabled();
    fireEvent.click(within(dialog).getByRole("checkbox"));
  }
  fireEvent.click(button);
  await waitFor(()=>expect(client.change).toHaveBeenCalledOnce());
  expect(client.change.mock.calls[0][0]).toEqual({action,goals:[{id:"archive",version:77}],...(action==="delete"?{confirmation:"delete-forever"}:{})});
});
it("drops a pending dialog on account change and never sends it",async()=>{
  const {client,rerender}=setup();
  fireEvent.click(await screen.findByRole("button",{name:"Rename UX Designer"}));
  client.list.mockResolvedValue({goals:[],current:null,nextOffset:null});
  await act(async()=>rerender(<PlanHistory ownerId="new" client={client}/>));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(client.change).not.toHaveBeenCalled();
});

import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import { describe, expect, it } from "vitest";

const agent = readFileSync(new URL("../public/assets/agent.js", import.meta.url), "utf8");
const customer = readFileSync(new URL("../public/assets/app.js", import.meta.url), "utf8");

describe("customer and agent initial data loading", () => {
  it("starts independent agent ticket and chat queues without serializing the requests", () => {
    expect(agent).toContain("const initialTicketLoad=shouldLoadTickets?load(false):Promise.resolve();");
    expect(agent).toContain("const initialChatLoad=shouldLoadChats?loadChats():Promise.resolve();");
    expect(agent).toContain('!["availability","chats"].includes(agentModuleView)');
    expect(agent).toContain('else renderWorkspaceOverview();');
  });

  it("starts customer live-chat restoration alongside ticket loading", () => {
    expect(customer).toContain("const initialLiveChatLoad=customerModule?Promise.resolve():refreshLiveChat().catch(()=>{});");
    expect(customer).toContain("loadTickets().then(async()=>");
    expect(customer).toContain("await initialLiveChatLoad;");
    expect(customer).toContain("if(!customerModule){initializeAiSupport();refreshNotifications().catch(()=>{});}");
  });

  it("keeps the updated portal scripts syntactically valid", () => {
    expect(() => new Script(agent)).not.toThrow();
    expect(() => new Script(customer)).not.toThrow();
  });
});

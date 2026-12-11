import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const html = readFileSync(resolve(process.cwd(), "public/knowledge.html"), "utf8");
const script = readFileSync(resolve(process.cwd(), "public/assets/knowledge-ai-widget.js"), "utf8");
const styles = readFileSync(resolve(process.cwd(), "public/assets/knowledge-ai-widget.css"), "utf8");
const publicPushWorker = readFileSync(resolve(process.cwd(), "public/hc-public-push/sw.js"), "utf8");
const pushDelivery = readFileSync(resolve(process.cwd(), "src/support/web-push-delivery.ts"), "utf8");
const agentHtml = readFileSync(resolve(process.cwd(), "public/agent.html"), "utf8");
const agentScript = readFileSync(resolve(process.cwd(), "public/assets/agent.js"), "utf8");
const agentStyles = readFileSync(resolve(process.cwd(), "public/assets/agent.css"), "utf8");

describe("public Knowledge Base AI widget shell", () => {
  it("ships the assistant markup and its deferred assets on the Knowledge Base page", () => {
    for (const id of [
      "hc-ai-root",
      "hc-ai-launch",
      "hc-ai-panel",
      "hc-ai-close",
      "hc-ai-history-toggle",
      "hc-ai-history",
      "hc-ai-new",
      "hc-ai-mute-toggle",
      "hc-ai-messages",
      "hc-ai-input",
      "hc-ai-send",
      "hc-ai-live-presence",
      "hc-ai-live-typing",
    ]) {
      expect(html).toContain('id="' + id + '"');
    }
    expect(html).toContain('/assets/knowledge-ai-widget.css');
    expect(html).toContain('/assets/knowledge-ai-widget.js');
    expect(html).toContain('data-prompt=');
    expect(html).toContain('id="hc-ai-human"');
    expect(html).toContain('id="hc-ai-escalation-form"');
    expect(html).toContain('id="hc-ai-ticket-verify-form"');
    expect(html).toContain('id="hc-ai-ticket-return"');
    expect(html).toContain('id="hc-ai-alert-settings-toggle"');
    expect(html).toContain('id="hc-ai-alert-enable"');
    expect(html).toContain('id="hc-ai-alert-disable"');
    expect(html).toContain('id="hc-ai-header-tools" class="hc-ai-header-history-row" hidden');
  });

  it("uses the public AI API, visitor/session ownership and idempotent sends", () => {
    expect(script).toContain("/v1/public/ai-conversations");
    expect(script).toContain("visitorKey:visitorId");
    expect(script).toContain("sessionId:sessionId");
    expect(script).toContain("clientMessageId:pendingClientId");
    expect(script).toContain("clientMessageId:pending.clientMessageId");
    expect(script).toContain("setHumanSendRetryStatus");
    expect(script).toContain("Retry sending");
    expect(script).toContain("if(text.length<1&&stagedAttachments.length===0)return");
    expect(script).toContain("if(pendingHumanSend){event.preventDefault();event.returnValue='';}");
    expect(styles).toContain(".hc-ai-retry-send");
    expect(script).toContain("refreshMessages(lastSequence)");
    expect(script).toContain("/feedback");
    expect(script).toContain("fa-thumbs-up");
    expect(script).toContain("fa-thumbs-down");
    expect(script).toContain("/escalate");
    expect(script).toContain("/guest-tickets/");
    expect(script).toContain("restoreEscalationState");
    expect(script).toContain("ticketReturnBtn.addEventListener('click',returnToHumanSupport)");
    expect(script).toContain("async function returnToHumanSupport");
    expect(script).toContain("/v1/public/push/subscriptions");
    expect(script).toContain("pushManager.subscribe");
    expect(script).toContain("playSupportSound");
    expect(script).toContain("/v1/public/live-chats/");
    expect(script).toContain("refreshLiveActivity");
    expect(script).toContain("scheduleVisitorTyping");
    expect(script).toContain("Support agent is typing");
    expect(styles).toContain(".hc-ai-live-presence");
    expect(styles).toContain(".hc-ai-live-typing");
    expect(publicPushWorker).toContain('addEventListener("push"');
    expect(publicPushWorker).toContain('addEventListener("notificationclick"');
    expect(pushDelivery).toContain("row.is_guest&&row.guest_ai_conversation_id");
    expect(pushDelivery).toContain("/knowledge.html?hc-ai-open=");
    expect(script).toContain("slice(0,10)");
    expect(script).toContain("count>=12");
    expect(script).toContain("otherAi.length");
    expect(script).not.toContain("admin-ajax.php");
  });

  it("shows customer typing in the agent workspace and sends the assigned agent typing lease", () => {
    expect(agentHtml).toContain('id="liveChatTyping"');
    expect(agentScript).toContain("/v1/live-chats/");
    expect(agentScript).toContain("/typing");
    expect(agentScript).toContain("/activity");
    expect(agentScript).toContain("scheduleAgentTyping");
    expect(agentScript).toContain("refreshLiveChatActivity");
    expect(agentStyles).toContain(".live-chat-typing");
  });

  it("keeps the panel responsive and supports keyboard and reduced-motion users", () => {
    expect(styles).toContain("@media(max-width:700px)");
    expect(styles).toContain("prefers-reduced-motion:reduce");
    expect(styles).toContain(":focus-visible");
    expect(styles).toContain("env(safe-area-inset-bottom)");
    expect(styles).toContain(".hc-ai-alert-settings");
  });
});

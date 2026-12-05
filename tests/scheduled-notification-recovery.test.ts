import { beforeEach,describe,expect,it,vi } from "vitest";

const jobs=vi.hoisted(()=>({
  expireQueue:vi.fn(),
  detectBreaches:vi.fn(),
  processEscalations:vi.fn(),
  drainAi:vi.fn(),
  flushOutbox:vi.fn(),
  flushPush:vi.fn(),
  purgeAttachments:vi.fn(),
}));

vi.mock("../src/app",()=>({handleRequest:vi.fn()}));
vi.mock("../src/support/outbox-publisher",()=>({flushSupportOutbox:jobs.flushOutbox}));
vi.mock("../src/support/ai-response-worker",()=>({drainAiResponseJobs:jobs.drainAi}));
vi.mock("../src/support/live-chat-queue-timeout",()=>({
  expireStaleWaitingLiveChats:jobs.expireQueue,
  liveChatQueueTimeoutFromEnv:()=>300,
}));
vi.mock("../src/support/ticket-sla",()=>({detectSupportTicketSlaBreaches:jobs.detectBreaches}));
vi.mock("../src/support/ticket-sla-escalations",()=>({processSupportTicketSlaEscalations:jobs.processEscalations}));
vi.mock("../src/support/web-push-delivery",()=>({flushWebPushDeliveries:jobs.flushPush}));
vi.mock("../src/support/attachments",()=>({purgeExpiredStagedAttachments:jobs.purgeAttachments}));

import worker from "../src/index";

describe("scheduled worker notification recovery",()=>{
  beforeEach(()=>{
    vi.clearAllMocks();
    jobs.expireQueue.mockResolvedValue({expired:0});
    jobs.detectBreaches.mockResolvedValue({breachesRecorded:0});
    jobs.processEscalations.mockResolvedValue({escalationsCreated:0});
    jobs.drainAi.mockResolvedValue({processed:0});
    jobs.flushOutbox.mockResolvedValue({claimed:0,delivered:0,retried:0,dead:0});
    jobs.flushPush.mockResolvedValue({processed:0,delivered:0,retried:0,expired:0,failed:0});
    jobs.purgeAttachments.mockResolvedValue({purged:0});
  });

  it("still flushes browser push when earlier scheduled jobs fail",async()=>{
    const db={} as D1Database;
    jobs.expireQueue.mockRejectedValueOnce(new Error("queue scan failed"));
    jobs.detectBreaches.mockRejectedValueOnce(new Error("SLA scan failed"));
    jobs.drainAi.mockRejectedValueOnce(new Error("AI worker failed"));
    jobs.flushOutbox.mockRejectedValueOnce(new Error("outbox flush failed"));
    const pending:Promise<unknown>[]=[];
    const context={waitUntil:(promise:Promise<unknown>)=>pending.push(promise)} as unknown as ExecutionContext;

    worker.scheduled({} as ScheduledController,{DB:db} as never,context);
    await Promise.all(pending);

    expect(jobs.expireQueue).toHaveBeenCalledOnce();
    expect(jobs.detectBreaches).toHaveBeenCalledOnce();
    expect(jobs.drainAi).toHaveBeenCalledOnce();
    expect(jobs.flushOutbox).toHaveBeenCalledOnce();
    expect(jobs.flushPush).toHaveBeenCalledOnce();
    expect(jobs.flushPush).toHaveBeenCalledWith(expect.objectContaining({DB:db}),{limit:50});
    expect(jobs.purgeAttachments).toHaveBeenCalledOnce();
  });
});

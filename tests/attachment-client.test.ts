import { readFileSync } from "node:fs";
import { runInThisContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";

describe("browser attachment upload retry", () => {
  afterEach(() => vi.unstubAllGlobals());


  it("rejects a changed file selection when retrying the same message attempt", async () => {
    vi.stubGlobal("window", { __HC_AGENT_BOOTSTRAP__: { sessionToken: "session-token" } });
    vi.stubGlobal("document", { addEventListener: vi.fn(), getElementById: () => null });
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ data: { attachmentId: "attachment-one" } }), { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);
    runInThisContext(readFileSync(new URL("../public/assets/attachments.js", import.meta.url), "utf8"));
    const upload = (window as unknown as { HCAttachments: { upload: (conversationId: string, files: File[], key: string) => Promise<string[]> } }).HCAttachments.upload;
    const first = new File(["one"], "one.txt", { type: "text/plain" });
    const second = new File(["two"], "two.txt", { type: "text/plain" });
    await upload("conversation-one", [first], "attempt-changed-selection");
    await expect(upload("conversation-one", [second], "attempt-changed-selection")).rejects.toThrow("selected files changed");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("resumes at the first file not uploaded when a later file fails", async () => {
    const status = { textContent: "" };
    const addEventListener = vi.fn();
    vi.stubGlobal("window", { __HC_AGENT_BOOTSTRAP__: { sessionToken: "session-token" } });
    vi.stubGlobal("document", {
      addEventListener,
      getElementById: (id: string) => id === "attachmentStatus" ? status : null,
    });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: { attachmentId: "attachment-one" } }), { status: 201 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ message: "temporary failure" }), { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: { attachmentId: "attachment-two" } }), { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);

    const assetSource = readFileSync(new URL("../public/assets/attachments.js", import.meta.url), "utf8");
    runInThisContext(assetSource);
    const files = [
      new File(["one"], "one.txt", { type: "text/plain" }),
      new File(["two"], "two.txt", { type: "text/plain" }),
    ];
    const upload = (window as unknown as { HCAttachments: { upload: (conversationId: string, files: File[], key: string) => Promise<string[]> } }).HCAttachments.upload;

    await expect(upload("conversation-one", files, "attempt-12345678")).rejects.toThrow("temporary failure");
    const ids = await upload("conversation-one", files, "attempt-12345678");

    expect(ids).toEqual(["attachment-one", "attachment-two"]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});

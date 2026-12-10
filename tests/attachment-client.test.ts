import { readFileSync } from "node:fs";
import { runInThisContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";

describe("browser attachment upload retry and store policy", () => {
  afterEach(() => vi.unstubAllGlobals());

  const policy = {
    maxFileSizeMb: 10,
    allowedExtensions: ["txt", "jpg", "jpeg", "png", "webp", "pdf", "zip", "doc", "docx"],
  };
  const policyResponse = () => new Response(JSON.stringify({ data: policy }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
  const attachmentResponse = (id: string) => new Response(JSON.stringify({ data: { attachmentId: id } }), { status: 201 });

  it("loads WordPress attachment settings before upload and rejects a changed file selection on retry", async () => {
    vi.stubGlobal("window", { __HC_AGENT_BOOTSTRAP__: { sessionToken: "session-token" } });
    vi.stubGlobal("document", { addEventListener: vi.fn(), getElementById: () => null });
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith("/attachment-policy")) return policyResponse();
      return attachmentResponse("attachment-one");
    });
    vi.stubGlobal("fetch", fetchMock);
    runInThisContext(readFileSync(new URL("../public/assets/attachments.js", import.meta.url), "utf8"));
    const api = (window as unknown as {
      HCAttachments: { upload: (conversationId: string, files: File[], key: string) => Promise<string[]> };
    }).HCAttachments;
    const first = new File(["one"], "one.txt", { type: "text/plain" });
    const second = new File(["two"], "two.txt", { type: "text/plain" });
    await api.upload("conversation-one", [first], "attempt-changed-selection");
    await expect(api.upload("conversation-one", [second], "attempt-changed-selection")).rejects.toThrow("selected files changed");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[0][0])).toContain("/attachment-policy");
  });

  it("resumes at the first file not uploaded when a later file fails", async () => {
    const status = { textContent: "" };
    const addEventListener = vi.fn();
    vi.stubGlobal("window", { __HC_AGENT_BOOTSTRAP__: { sessionToken: "session-token" } });
    vi.stubGlobal("document", {
      addEventListener,
      getElementById: (id: string) => id === "attachmentStatus" ? status : null,
    });
    const uploads = [
      attachmentResponse("attachment-one"),
      new Response(JSON.stringify({ message: "temporary failure" }), { status: 503 }),
      attachmentResponse("attachment-two"),
    ];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith("/attachment-policy")) return policyResponse();
      const next = uploads.shift();
      if (!next) throw new Error("unexpected_upload_request");
      return next;
    });
    vi.stubGlobal("fetch", fetchMock);

    runInThisContext(readFileSync(new URL("../public/assets/attachments.js", import.meta.url), "utf8"));
    const files = [
      new File(["one"], "one.txt", { type: "text/plain" }),
      new File(["two"], "two.txt", { type: "text/plain" }),
    ];
    const upload = (window as unknown as {
      HCAttachments: { upload: (conversationId: string, files: File[], key: string) => Promise<string[]> };
    }).HCAttachments.upload;

    await expect(upload("conversation-one", files, "attempt-12345678")).rejects.toThrow("temporary failure");
    const ids = await upload("conversation-one", files, "attempt-12345678");

    expect(ids).toEqual(["attachment-one", "attachment-two"]);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("enforces the configured extension allow-list and maximum size in the browser", async () => {
    vi.stubGlobal("window", { __HC_AGENT_BOOTSTRAP__: { sessionToken: "session-token" } });
    vi.stubGlobal("document", { addEventListener: vi.fn(), getElementById: () => null });
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      data: { maxFileSizeMb: 1, allowedExtensions: ["pdf"] },
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    runInThisContext(readFileSync(new URL("../public/assets/attachments.js", import.meta.url), "utf8"));
    const upload = (window as unknown as {
      HCAttachments: { upload: (conversationId: string, files: File[], key: string) => Promise<string[]> };
    }).HCAttachments.upload;

    await expect(upload("conversation-policy", [new File(["text"], "note.txt", { type: "text/plain" })], "policy-ext-0001"))
      .rejects.toThrow("not enabled");
    await expect(upload("conversation-policy", [new File([new Uint8Array(1024 * 1024 + 1)], "large.pdf", { type: "application/pdf" })], "policy-size-0002"))
      .rejects.toThrow("1 MB");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

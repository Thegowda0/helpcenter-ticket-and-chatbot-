import { describe, expect, it, vi } from "vitest";
import { handleScannerRequest } from "./index";
const bytes = new TextEncoder().encode("scanner test fixture");
async function hash(data: Uint8Array) {
 const digest=await crypto.subtle.digest("SHA-256",data);
 return [...new Uint8Array(digest)].map(v=>v.toString(16).padStart(2,"0")).join("");
}
function req(data:Uint8Array,digest:string) {
 return new Request("https://internal/v1/scan",{method:"POST",headers:{"Content-Type":"image/png","X-Attachment-Id":"att_test_01","X-Content-Length":String(data.byteLength),"X-Content-SHA256":digest},body:data});
}
describe("private attachment scanner Worker",()=>{
 it("rejects a bad digest before forwarding",async()=>{
  const spy=vi.spyOn(globalThis,"fetch");
  const response=await handleScannerRequest(req(bytes,"0".repeat(64)),{CLAMAV_GATEWAY_URL:"https://scanner.example.test",SCANNER_GATEWAY_TOKEN:"secret"});
  expect(response.status).toBe(400);expect(spy).not.toHaveBeenCalled();spy.mockRestore();
 });
 it("forwards verified bytes and validates the gateway digest",async()=>{
  const digest=await hash(bytes);const spy=vi.spyOn(globalThis,"fetch").mockResolvedValue(Response.json({verdict:"clean",sha256:digest}));
  const response=await handleScannerRequest(req(bytes,digest),{CLAMAV_GATEWAY_URL:"https://scanner.example.test/base",SCANNER_GATEWAY_TOKEN:"secret"});
  expect(response.status).toBe(200);expect(await response.json()).toEqual({verdict:"clean",sha256:digest});
  const [url,init]=spy.mock.calls[0];expect(String(url)).toBe("https://scanner.example.test/v1/scan");
  expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer secret");spy.mockRestore();
 });
 it("fails closed on a gateway digest mismatch",async()=>{
  const digest=await hash(bytes);const spy=vi.spyOn(globalThis,"fetch").mockResolvedValue(Response.json({verdict:"clean",sha256:"f".repeat(64)}));
  const response=await handleScannerRequest(req(bytes,digest),{CLAMAV_GATEWAY_URL:"https://scanner.example.test",SCANNER_GATEWAY_TOKEN:"secret"});
  expect(response.status).toBe(503);spy.mockRestore();
 });
 it("refuses non-HTTPS gateway URLs",async()=>{
  const digest=await hash(bytes);const response=await handleScannerRequest(req(bytes,digest),{CLAMAV_GATEWAY_URL:"http://scanner.example.test",SCANNER_GATEWAY_TOKEN:"secret"});
  expect(response.status).toBe(503);
 });
 it("preserves a rejected malware verdict from the gateway",async()=>{
  const digest=await hash(bytes);const spy=vi.spyOn(globalThis,"fetch").mockResolvedValue(Response.json({verdict:"rejected",sha256:digest}));
  const response=await handleScannerRequest(req(bytes,digest),{CLAMAV_GATEWAY_URL:"https://scanner.example.test",SCANNER_GATEWAY_TOKEN:"secret"});
  expect(response.status).toBe(200);expect(await response.json()).toEqual({verdict:"rejected",sha256:digest});spy.mockRestore();
 });
 it("accepts the HCK default ZIP, DOC and DOCX content types for malware scanning",async()=>{
  const digest=await hash(bytes);
  const forwarded:string[]=[];
  const spy=vi.spyOn(globalThis,"fetch").mockImplementation(async(_input,init)=>{
   forwarded.push(new Headers(init?.headers).get("Content-Type")||"");
   return Response.json({verdict:"clean",sha256:digest});
  });
  const types=[
   "application/zip",
   "application/msword",
   "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ];
  for(const type of types){
   const request=new Request("https://internal/v1/scan",{
    method:"POST",
    headers:{"Content-Type":type,"X-Attachment-Id":"att_test_01","X-Content-Length":String(bytes.byteLength),"X-Content-SHA256":digest},
    body:bytes,
   });
   const response=await handleScannerRequest(request,{CLAMAV_GATEWAY_URL:"https://scanner.example.test",SCANNER_GATEWAY_TOKEN:"secret"});
   expect(response.status).toBe(200);
  }
  expect(forwarded).toEqual(types);
  spy.mockRestore();
 });

 it("fails closed when the gateway is unavailable or returns non-JSON",async()=>{
  const digest=await hash(bytes);const spy=vi.spyOn(globalThis,"fetch").mockResolvedValue(new Response("upstream unavailable",{status:502}));
  const response=await handleScannerRequest(req(bytes,digest),{CLAMAV_GATEWAY_URL:"https://scanner.example.test",SCANNER_GATEWAY_TOKEN:"secret"});
  expect(response.status).toBe(503);spy.mockRestore();
 });
 it("rejects unsupported MIME types and invalid request paths",async()=>{
  const digest=await hash(bytes);const unsupported=new Request("https://internal/v1/scan",{method:"POST",headers:{"Content-Type":"application/x-msdownload","X-Attachment-Id":"att_test_01","X-Content-Length":String(bytes.byteLength),"X-Content-SHA256":digest},body:bytes});
  expect((await handleScannerRequest(unsupported,{CLAMAV_GATEWAY_URL:"https://scanner.example.test",SCANNER_GATEWAY_TOKEN:"secret"})).status).toBe(400);
  const wrongPath=new Request("https://internal/v1/scan/extra",{method:"POST",body:bytes});
  expect((await handleScannerRequest(wrongPath,{CLAMAV_GATEWAY_URL:"https://scanner.example.test",SCANNER_GATEWAY_TOKEN:"secret"})).status).toBe(404);
 });

});
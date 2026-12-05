import { describe,expect,it } from "vitest";
import { addSupportBusinessMinutes,DEFAULT_SUPPORT_BUSINESS_HOURS,validateSupportBusinessHours } from "../src/support/ticket-sla-calendar";

describe("business-hours SLA calendar",()=>{
 const hours={...DEFAULT_SUPPORT_BUSINESS_HOURS,enabled:true,timezone:"UTC",weekdays:[1,2,3,4,5],startTime:"09:00",endTime:"17:00",holidays:["2026-12-07"]};
 it("keeps disabled schedules on elapsed-time behavior",()=>{
  expect(addSupportBusinessMinutes("2026-12-05T12:00:00.000Z",120,DEFAULT_SUPPORT_BUSINESS_HOURS)).toBe("2026-12-05T14:00:00.000Z");
 });
 it("moves a deadline across the end of a business day and weekend",()=>{
  expect(addSupportBusinessMinutes("2026-12-04T16:00:00.000Z",120,hours)).toBe("2026-12-08T10:00:00.000Z");
 });
 it("skips configured holidays",()=>{
  expect(addSupportBusinessMinutes("2026-12-04T16:00:00.000Z",60,hours)).toBe("2026-12-08T10:00:00.000Z");
 });
 it("validates IANA timezone, weekday and time windows",()=>{
  expect(()=>validateSupportBusinessHours({...hours,timezone:"Mars/Olympus"})).toThrow();
  expect(()=>validateSupportBusinessHours({...hours,weekdays:[1,1]})).toThrow();
  expect(()=>validateSupportBusinessHours({...hours,startTime:"18:00"})).toThrow();
 });
});

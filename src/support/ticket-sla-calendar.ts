import { HttpError } from "../http/errors";

export interface SupportBusinessHours {
  enabled: boolean;
  timezone: string;
  weekdays: number[];
  startTime: string;
  endTime: string;
  holidays: string[];
}
export const DEFAULT_SUPPORT_BUSINESS_HOURS: SupportBusinessHours = {
  enabled: false, timezone: "UTC", weekdays: [1,2,3,4,5],
  startTime: "09:00", endTime: "17:00", holidays: [],
};
function validTime(value: string): boolean {
  if (typeof value !== "string" || !/^\d{2}:\d{2}$/.test(value)) return false;
  const [hour, minute] = value.split(":").map(Number);
  return hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59;
}
function parseLocalParts(date: Date, timezone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone, year:"numeric", month:"2-digit", day:"2-digit",
    hour:"2-digit", minute:"2-digit", second:"2-digit", hourCycle:"h23",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(part=>[part.type,part.value]));
  return {year:Number(values.year),month:Number(values.month),day:Number(values.day),
    hour:Number(values.hour),minute:Number(values.minute),second:Number(values.second)};
}
function localWallTimeToUtc(year:number,month:number,day:number,hour:number,minute:number,timezone:string):number {
  const desired=Date.UTC(year,month-1,day,hour,minute,0);
  let guess=desired;
  for(let i=0;i<4;i++){
    const p=parseLocalParts(new Date(guess),timezone);
    const represented=Date.UTC(p.year,p.month-1,p.day,p.hour,p.minute,p.second);
    const delta=desired-represented;
    if(delta===0)break;
    guess+=delta;
  }
  return guess;
}
export function validateSupportBusinessHours(input: SupportBusinessHours): SupportBusinessHours {
  if(!input||typeof input.enabled!=="boolean"||typeof input.timezone!=="string"||input.timezone.length>80||
     !validTime(input.startTime)||!validTime(input.endTime)||input.startTime>=input.endTime||
     !Array.isArray(input.weekdays)||input.weekdays.length<1||input.weekdays.length>7||
     input.weekdays.some(day=>!Number.isInteger(day)||day<0||day>6)||new Set(input.weekdays).size!==input.weekdays.length||
     !Array.isArray(input.holidays)||input.holidays.length>366||input.holidays.some(day=>typeof day!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(day)||new Date(day+"T00:00:00.000Z").toISOString().slice(0,10)!==day)){
    throw new HttpError(400,"invalid_business_hours","Business hours configuration is invalid.");
  }
  try { new Intl.DateTimeFormat("en-US",{timeZone:input.timezone}).format(new Date()); }
  catch { throw new HttpError(400,"invalid_business_timezone","The business-hours time zone is not recognized."); }
  return {...input,weekdays:[...input.weekdays].sort((a,b)=>a-b),holidays:[...new Set(input.holidays)].sort()};
}
export function addSupportBusinessMinutes(startAt:string,minutes:number,hours:SupportBusinessHours):string {
  const start=Date.parse(startAt);
  if(!Number.isFinite(start)||!Number.isInteger(minutes)||minutes<1)throw new HttpError(400,"invalid_sla_duration","The SLA start time or duration is invalid.");
  if(!hours.enabled)return new Date(start+minutes*60000).toISOString();
  const config=validateSupportBusinessHours(hours);
  let remaining=minutes;
  // Iterate local calendar days. Conversion through Intl keeps offsets aligned with DST.
  const initial=parseLocalParts(new Date(start),config.timezone);
  const base=Date.UTC(initial.year,initial.month-1,initial.day);
  for(let dayOffset=0;dayOffset<3700&&remaining>0;dayOffset++){
    const day=new Date(base+dayOffset*86400000);
    const year=day.getUTCFullYear(),month=day.getUTCMonth()+1,date=day.getUTCDate();
    const key=`${year.toString().padStart(4,"0")}-${month.toString().padStart(2,"0")}-${date.toString().padStart(2,"0")}`;
    const weekday=day.getUTCDay();
    if(!config.weekdays.includes(weekday)||config.holidays.includes(key))continue;
    const [openHour,openMinute]=config.startTime.split(":").map(Number);
    const [closeHour,closeMinute]=config.endTime.split(":").map(Number);
    const open=localWallTimeToUtc(year,month,date,openHour,openMinute,config.timezone);
    const close=localWallTimeToUtc(year,month,date,closeHour,closeMinute,config.timezone);
    const cursor=Math.max(start,open);
    const available=Math.max(0,Math.floor((close-cursor)/60000));
    if(available<=0)continue;
    if(remaining<=available)return new Date(cursor+remaining*60000).toISOString();
    remaining-=available;
  }
  throw new HttpError(400,"sla_calendar_horizon_exceeded","The business-hours deadline exceeds the supported calendar horizon.");
}

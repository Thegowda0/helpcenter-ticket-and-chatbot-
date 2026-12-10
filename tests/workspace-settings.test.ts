import { describe, expect, it } from "vitest";
import { getWorkspaceSettings, updateWorkspaceSettings } from "../src/support/workspace-settings";

function database(initial: Record<string, unknown> | null = null): D1Database {
  let row = initial;
  const db = {
    prepare(sql: string) {
      return {
        async first() { return row; },
        bind(...values: unknown[]) {
          return {
            async run() {
              if (sql.includes("INSERT INTO support_workspace_settings")) {
                const [organizationName,supportEmail,supportWebsite,supportPhone,liveChatUrl,ticketsEnabled,showContactFaqs,timezone,actor,updatedAt,expectedVersion]=values;
                if (row && row.version !== expectedVersion) return {success:true,meta:{changes:0}};
                row={organizationName,supportEmail,supportWebsite,supportPhone,liveChatUrl,ticketsEnabled,showContactFaqs,timezone,version:Number(row?.version||0)+1,updatedAt,updatedByPrincipalId:actor};
                return {success:true,meta:{changes:1}};
              }
              return {success:true,meta:{changes:0}};
            },
          };
        },
      };
    },
  };
  return db as unknown as D1Database;
}

describe("workspace profile settings",()=>{
  it("returns safe defaults before an administrator saves a profile",async()=>{
    const result=await getWorkspaceSettings(database());
    expect(result).toMatchObject({organizationName:"HelpCenter",supportEmail:"",supportWebsite:"",supportPhone:"",liveChatUrl:"/?view=live-support",ticketsEnabled:true,showContactFaqs:true,timezone:"UTC",version:0});
  });
  it("persists a validated profile and increments its version",async()=>{
    const db=database();
    const result=await updateWorkspaceSettings(db,{organizationName:"Acme Support",supportEmail:"help@acme.example",supportWebsite:"https://support.acme.example",supportPhone:"+1 555 0100",liveChatUrl:"/?view=live-support",ticketsEnabled:true,showContactFaqs:true,timezone:"Asia/Kolkata",expectedVersion:0,actorPrincipalId:"admin-1"});
    expect(result).toMatchObject({organizationName:"Acme Support",supportEmail:"help@acme.example",supportWebsite:"https://support.acme.example",supportPhone:"+1 555 0100",liveChatUrl:"/?view=live-support",ticketsEnabled:true,showContactFaqs:true,timezone:"Asia/Kolkata",version:1});
  });
  it("rejects invalid email, insecure website and invalid timezone",async()=>{
    const db=database();
    await expect(updateWorkspaceSettings(db,{organizationName:"Acme",supportEmail:"bad-email",supportWebsite:"",supportPhone:"",liveChatUrl:"/?view=live-support",ticketsEnabled:true,showContactFaqs:true,timezone:"UTC",expectedVersion:0,actorPrincipalId:"admin-1"})).rejects.toMatchObject({code:"invalid_workspace_email"});
    await expect(updateWorkspaceSettings(db,{organizationName:"Acme",supportEmail:"",supportWebsite:"http://example.com",supportPhone:"",liveChatUrl:"/?view=live-support",ticketsEnabled:true,showContactFaqs:true,timezone:"UTC",expectedVersion:0,actorPrincipalId:"admin-1"})).rejects.toMatchObject({code:"invalid_workspace_website"});
    await expect(updateWorkspaceSettings(db,{organizationName:"Acme",supportEmail:"",supportWebsite:"",supportPhone:"",liveChatUrl:"/?view=live-support",ticketsEnabled:true,showContactFaqs:true,timezone:"Mars/Olympus",expectedVersion:0,actorPrincipalId:"admin-1"})).rejects.toMatchObject({code:"invalid_workspace_timezone"});
  });
  it("validates optional phone and Live Chat destinations",async()=>{
    const db=database();
    const base={organizationName:"Acme",supportEmail:"",supportWebsite:"",supportPhone:"",liveChatUrl:"/?view=live-support",ticketsEnabled:true,showContactFaqs:true,timezone:"UTC",expectedVersion:0,actorPrincipalId:"admin-1"};
    await expect(updateWorkspaceSettings(db,{...base,supportPhone:"call-me-now"})).rejects.toMatchObject({code:"invalid_workspace_phone"});
    await expect(updateWorkspaceSettings(db,{...base,liveChatUrl:"javascript:alert(1)"})).rejects.toMatchObject({code:"invalid_workspace_live_chat_url"});
    await expect(updateWorkspaceSettings(db,{...base,liveChatUrl:"//untrusted.example"})).rejects.toMatchObject({code:"invalid_workspace_live_chat_url"});
  });
  it("rejects stale versions instead of overwriting another administrator's changes",async()=>{
    const db=database({organizationName:"Existing",supportEmail:"",supportWebsite:"",timezone:"UTC",version:2,updatedAt:"2026-01-01T00:00:00.000Z"});
    await expect(updateWorkspaceSettings(db,{organizationName:"New name",supportEmail:"",supportWebsite:"",supportPhone:"",liveChatUrl:"/?view=live-support",ticketsEnabled:true,showContactFaqs:true,timezone:"UTC",expectedVersion:1,actorPrincipalId:"admin-1"})).rejects.toMatchObject({code:"workspace_settings_conflict"});
  });
});

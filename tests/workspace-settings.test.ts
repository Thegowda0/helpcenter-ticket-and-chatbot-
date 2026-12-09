import { describe, expect, it } from "vitest";
import { getWorkspaceSettings, updateWorkspaceSettings } from "../src/support/workspace-settings";
import { HttpError } from "../src/http/errors";

function database(initial: Record<string, unknown> | null = null): D1Database {
  let row = initial;
  const db = {
    prepare(sql: string) {
      return {
        bind(...values: unknown[]) {
          return {
            async first() { return row; },
            async run() {
              if (sql.includes("INSERT INTO support_workspace_settings")) {
                const [organizationName,supportEmail,supportWebsite,timezone,actor,updatedAt,expectedVersion]=values;
                if (row && row.version !== expectedVersion) return {success:true,meta:{changes:0}};
                row={organizationName,supportEmail,supportWebsite,timezone,version:Number(row?.version||0)+1,updatedAt,updatedByPrincipalId:actor};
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
    expect(result).toMatchObject({organizationName:"HelpCenter",supportEmail:"",supportWebsite:"",timezone:"UTC",version:0});
  });
  it("persists a validated profile and increments its version",async()=>{
    const db=database();
    const result=await updateWorkspaceSettings(db,{organizationName:"Acme Support",supportEmail:"help@acme.example",supportWebsite:"https://support.acme.example",timezone:"Asia/Kolkata",expectedVersion:0,actorPrincipalId:"admin-1"});
    expect(result).toMatchObject({organizationName:"Acme Support",supportEmail:"help@acme.example",supportWebsite:"https://support.acme.example",timezone:"Asia/Kolkata",version:1});
  });
  it("rejects invalid email, insecure website and invalid timezone",async()=>{
    const db=database();
    await expect(updateWorkspaceSettings(db,{organizationName:"Acme",supportEmail:"bad-email",supportWebsite:"",timezone:"UTC",expectedVersion:0,actorPrincipalId:"admin-1"})).rejects.toMatchObject({code:"invalid_workspace_email"});
    await expect(updateWorkspaceSettings(db,{organizationName:"Acme",supportEmail:"",supportWebsite:"http://example.com",timezone:"UTC",expectedVersion:0,actorPrincipalId:"admin-1"})).rejects.toMatchObject({code:"invalid_workspace_website"});
    await expect(updateWorkspaceSettings(db,{organizationName:"Acme",supportEmail:"",supportWebsite:"",timezone:"Mars/Olympus",expectedVersion:0,actorPrincipalId:"admin-1"})).rejects.toMatchObject({code:"invalid_workspace_timezone"});
  });
  it("rejects stale versions instead of overwriting another administrator's changes",async()=>{
    const db=database({organizationName:"Existing",supportEmail:"",supportWebsite:"",timezone:"UTC",version:2,updatedAt:"2026-01-01T00:00:00.000Z"});
    await expect(updateWorkspaceSettings(db,{organizationName:"New name",supportEmail:"",supportWebsite:"",timezone:"UTC",expectedVersion:1,actorPrincipalId:"admin-1"})).rejects.toMatchObject({code:"workspace_settings_conflict"});
  });
});

import { admin,must } from "./database";
import { isOperator,type AppRecord,type Profile } from "./model";
import { assertReader,recordById,visibleRecord } from "./records";
import { AppError,parse,uuid } from "./validation";
import { z } from "zod";

export type JobHistoryRow={key:string;id:string|null;title:string;status:string;type:string;date:string;
  amount?:number;refunded?:number;completion?:string};
export type JobHistory={summary?:{visits:number;invoiced:number;received:number;refunded:number};rows:JobHistoryRow[];more:boolean};

export async function jobHistory(profile:Profile,query:URLSearchParams) {
  const body=parse(z.object({id:uuid,page:z.coerce.number().int().min(1).max(10000).default(1)}),Object.fromEntries(query));
  const db=admin();
  const row=await recordById(db,body.id);
  assertReader(profile,row);
  if(row.kind!=="job"||!isOperator(profile)&&profile.role!=="technician")throw new AppError("Open an assigned job.",403,"ACCESS");
  return must(await db.rpc("app_home_job_history",{p_actor:profile.id,p_job:row.id,p_offset:(body.page-1)*20})) as JobHistory;
}

export async function jobHistoryRecord(profile:Profile,id:string):Promise<AppRecord> {
  if(!isOperator(profile)&&profile.role!=="technician")throw new AppError("Open an assigned job.",403,"ACCESS");
  const row=await recordById(admin(),id);
  assertReader(profile,row);
  if(!["job","invoice"].includes(row.kind))throw new AppError("Choose a job or invoice.",404);
  return visibleRecord(profile,row);
}

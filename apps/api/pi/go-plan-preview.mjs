import {createHash} from 'node:crypto';
import {exact} from '../../planner/domain.mjs';
import {fail, scope} from '../store.mjs';
import {prepareGoPlan} from './go-plan.mjs';
import {isGraphPlanInput, prepareGraphPlan} from './graph-plan-context.mjs';
import {readPiGoSelection} from './settings.mjs';

// Same builder as admission, no job, grant, socket, event or receipt. Exact
// grants can cover generated source excerpts without enabling arbitrary asks.
export async function previewGoPlan(ctx) {
  if (ctx.actor?.actorType !== 'human' || ctx.actor.role !== 'owner') fail(403,'owner_required');
  const graph = isGraphPlanInput(ctx.body);
  if (!graph && !exact(ctx.body,['requirement','acceptance'])) fail(422,'invalid_fields');
  const key = await scope(ctx);
  const {rows:[project]} = await ctx.client.query('SELECT value FROM rf_project WHERE w=$1 AND p=$2 FOR SHARE',key);
  const selection = await readPiGoSelection(ctx);
  if (!selection) fail(409,'pi_go_required');
  const {text,sourceIds} = graph ? prepareGraphPlan(project?.value ?? {},ctx.actor,ctx.body,{preview:true}) :
    prepareGoPlan(project?.value ?? {},ctx.actor,ctx.body);
  return {...selection,text,sourceIds,promptSha256:createHash('sha256').update(text,'utf8').digest('hex')};
}

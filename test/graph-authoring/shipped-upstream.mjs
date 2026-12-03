// Offline fixture: synthetic OpenCode-compatible SSE, never a live provider.
export function graphUpstream() {
  const calls = {usage:0, chat:0};
  const chunk = (choices, usage) => ({id:'synthetic',object:'chat.completion.chunk',model:'deepseek-v4.1-flash',choices,...(usage ? {usage} : {})});
  const plan = {summary:'Synthetic review workflow',ops:[
    ['c','r','requirement','Review changes','Every synthetic change receives a review.'],
    ['c','a1','acceptance','Submit changes','A synthetic change can be submitted.'],
    ['c','a2','acceptance','Review changes','A synthetic review can be recorded.'],
    ['c','a3','acceptance','Resolve comments','Synthetic comments can be resolved.'],
    ['c','a4','acceptance','Complete review','A synthetic review can be completed.'],
    ['c','p1','work_package','Submission','Implement synthetic submission.'],
    ['c','p2','work_package','Review','Implement synthetic review.'],
    ['c','p3','work_package','Resolution','Implement synthetic resolution.'],
    ['c','p4','work_package','Completion','Implement synthetic completion.'],
    ...[1,2,3,4].map(i=>['+','verifies',`a${i}`,'r']),
    ...[1,2,3,4].map(i=>['+','implements',`p${i}`,'r']),
    ...[2,3,4].map(i=>['+','depends_on',`p${i}`,`p${i-1}`]),
  ]};
  return {calls,upstream:{
    async usage({signal}) {signal.throwIfAborted(); calls.usage++; const meter={percent:0,status:'ok',resetsAt:new Date(Date.now()+3600000).toISOString()}; return JSON.stringify({usage:{rolling:meter,weekly:meter,monthly:meter}});},
    async chat({signal}) {signal.throwIfAborted(); if (++calls.chat > 1) throw Error('unexpected second synthetic provider request');
      const usage={prompt_tokens:120,completion_tokens:24,total_tokens:144,cost:0,opencode:{billing_source:'go',allowance:0.00072,list_cost:0.00072,tokens:{input:120,output:24,reasoning:0,cache_read:0,cache_write_5m:0,cache_write_1h:0}}};
      return [chunk([{index:0,delta:{content:JSON.stringify(plan)},finish_reason:null}]),chunk([{index:0,delta:{},finish_reason:'stop'}]),chunk([],usage)].map(x=>`data: ${JSON.stringify(x)}\n\n`).join('')+'data: [DONE]\n\n';
    },
  }};
}

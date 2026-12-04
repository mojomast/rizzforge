// Offline fixture: synthetic OpenCode-compatible SSE, never a live provider.
export function graphUpstream() {
  const calls = {usage:0, chat:0};
  const chunk = (choices, usage) => ({id:'synthetic',object:'chat.completion.chunk',model:'deepseek-v4.1-flash',choices,...(usage ? {usage} : {})});
  const plan = {summary:'Synthetic review workflow',ops:[
    ['c','r','requirement','Review changes','Changes receive review.'],
    ['c','a1','acceptance','Submit changes','A change can be submitted.'],
    ['c','a2','acceptance','Review changes','A review can be recorded.'],
    ['c','a3','acceptance','Resolve comments','Comments can be resolved.'],
    ['c','a4','acceptance','Complete review','A review can be completed.'],
    ['c','p1','work_package','Submission','Implement submission.'],
    ['c','p2','work_package','Review','Implement review.'],
    ['c','p3','work_package','Resolution','Implement resolution.'],
    ['c','p4','work_package','Completion','Implement completion.'],
    ...[1,2,3,4].map(i=>['+','verifies',`a${i}`,'r']),
    ...[1,2,3,4].map(i=>['+','implements',`p${i}`,'r']),
    ...[2,3,4].map(i=>['+','depends_on',`p${i}`,`p${i-1}`]),
  ]};
  return {calls,upstream:{
    async usage({signal}) {signal.throwIfAborted(); calls.usage++; const meter={percent:0,status:'ok',resetsAt:new Date(Date.now()+3600000).toISOString()}; return JSON.stringify({usage:{rolling:meter,weekly:meter,monthly:meter}});},
    async chat({signal,body}) {signal.throwIfAborted(); if (++calls.chat > 3) throw Error('unexpected synthetic provider request');
      let result=plan;
      if(calls.chat===3){
        const context=JSON.parse(JSON.parse(body).messages[1].content.split('\n').at(-1));
        if(context.repair?.[1]!=='Synthetic review needs an explicit accessibility check.' || context.sources.length!==1) throw Error('missing reviewed repair input');
        result={summary:'Revised synthetic check',ops:[['u',context.sources[0][0],'Accessible review','Review includes an accessibility check.']]};
      }
      const usage={prompt_tokens:220,completion_tokens:420,total_tokens:640,cost:0,opencode:{billing_source:'go',allowance:0.006,list_cost:0.006,tokens:{input:220,output:420,reasoning:0,cache_read:0,cache_write_5m:0,cache_write_1h:0}}};
      return [chunk([{index:0,delta:{content:JSON.stringify(result)},finish_reason:null}]),chunk([{index:0,delta:{},finish_reason:'stop'}]),chunk([],usage)].map(x=>`data: ${JSON.stringify(x)}\n\n`).join('')+'data: [DONE]\n\n';
    },
  }};
}

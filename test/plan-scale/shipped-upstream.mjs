// Entirely generated synthetic traffic; this is not a recording of any provider.
export function scaleUpstream() {
  const calls={usage:0,chat:0};
  const plan={summary:'Synthetic seven-part workflow',ops:[
    ...['requirement','acceptance','work_package'].flatMap((type,k)=>Array.from({length:7},(_,i)=>['c',`${['r','a','p'][k]}${i+1}`,type,`Synthetic ${type} ${i+1}`,`Synthetic workflow ${type} ${i+1}. ${'A clear and independently verifiable outcome. '.repeat(3)}`])),
    ...Array.from({length:7},(_,i)=>['+','verifies',`a${i+1}`,`r${i+1}`]),
    ...Array.from({length:7},(_,i)=>['+','implements',`p${i+1}`,`r${i+1}`]),
    ...[[2,1],[3,1],[4,2],[4,3],[5,2],[5,3],[6,4],[7,5]].map(([a,b])=>['+','depends_on',`p${a}`,`p${b}`]),
  ]};
  const chunk=(choices,usage)=>({id:'synthetic',object:'chat.completion.chunk',model:'deepseek-v4.1-flash',choices,...(usage?{usage}:{})});
  return {calls,upstream:{
    async usage({signal}) {signal.throwIfAborted();calls.usage++;const m={percent:0,status:'ok',resetsAt:new Date(Date.now()+3600000).toISOString()};return JSON.stringify({usage:{rolling:m,weekly:m,monthly:m}});},
    async chat({signal}) {signal.throwIfAborted();if(++calls.chat!==1) throw Error('unexpected synthetic provider request');
      const content=JSON.stringify(plan), frames=[];
      // 1170 reasoning chunks plus content, finish and usage = 1173 frames.
      for(let i=0;i<1170;i++) frames.push({model:'deepseek-v4.1-flash',choices:[{index:0,delta:{reasoning_content:''},finish_reason:null}]});
      frames.push(chunk([{index:0,delta:{content},finish_reason:null}]));
      frames.push(chunk([{index:0,delta:{},finish_reason:'stop'}]));
      frames.push(chunk([],{prompt_tokens:220,completion_tokens:2713,total_tokens:2933,cost:0,opencode:{billing_source:'go',allowance:0.041,list_cost:0.041,tokens:{input:220,output:2713,reasoning:2300,cache_read:0,cache_write_5m:0,cache_write_1h:0}}}));
      const serialize=()=>frames.map(x=>`data: ${JSON.stringify(x)}\n\n`).join('')+'data: [DONE]\n\n';
      let remaining=165313-Buffer.byteLength(serialize());
      for(let i=0;i<1170;i++){const n=Math.ceil(remaining/(1170-i));frames[i].choices[0].delta.reasoning_content='x'.repeat(n);remaining-=n;}
      return serialize();
    }
  }};
}

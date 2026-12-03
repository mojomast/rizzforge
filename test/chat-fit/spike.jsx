import React, {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {AssistantRuntimeProvider, ComposerPrimitive, MessagePrimitive, ThreadPrimitive, useExternalStoreRuntime} from '@assistant-ui/react';

function Spike() {
  const [messages, setMessages] = useState([{id:'fixture', role:'assistant', content:'Synthetic welcome'}]);
  const runtime = useExternalStoreRuntime({messages, convertMessage:m => m, onNew:async message => {
    setMessages(previous => [...previous, {id:`fixture-${previous.length}`, role:'user', content:message.content}]);
  }});
  return <AssistantRuntimeProvider runtime={runtime}>
    <ThreadPrimitive.Root>
      <ThreadPrimitive.Viewport autoScroll={false}>
        <ThreadPrimitive.Messages>{() => <MessagePrimitive.Root><MessagePrimitive.Parts /></MessagePrimitive.Root>}</ThreadPrimitive.Messages>
      </ThreadPrimitive.Viewport>
      <ComposerPrimitive.Root aria-label="Synthetic composer">
        <label htmlFor="spike-input">Synthetic message</label>
        <ComposerPrimitive.Input asChild id="spike-input" autoFocus={false}><textarea rows={3} /></ComposerPrimitive.Input>
        <ComposerPrimitive.Send>Send</ComposerPrimitive.Send>
      </ComposerPrimitive.Root>
    </ThreadPrimitive.Root>
  </AssistantRuntimeProvider>;
}

createRoot(document.querySelector('main')).render(<Spike />);

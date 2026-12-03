import React from 'react';
import { createRoot } from 'react-dom/client';
import { ReactFlow, Controls } from '@xyflow/react';
import dagre from '@dagrejs/dagre';
import '@xyflow/react/dist/style.css';
import './spike.css';

const graph = new dagre.graphlib.Graph().setGraph({ rankdir: 'LR' }).setDefaultEdgeLabel(() => ({}));
for (const id of ['source', 'work']) graph.setNode(id, { width: 160, height: 40 });
graph.setEdge('source', 'work');
dagre.layout(graph);
const nodes = graph.nodes().map(id => {
  const {x, y} = graph.node(id);
  return { id, position: {x: x - 80, y: y - 20}, data: {label: id}, width: 160, height: 40 };
});
createRoot(document.querySelector('#root')).render(<ReactFlow nodes={nodes} edges={[{id: 'requires', source: 'source', target: 'work'}]} maxZoom={4} fitView><Controls /></ReactFlow>);

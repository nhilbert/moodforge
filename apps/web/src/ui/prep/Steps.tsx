// The bar over both steps: the adventure's name, how far it is, and the screen's main button.

import { EditableTitle } from "../EditableTitle";

export function Steps({ step, done = false, title, onRename, sub, canPlan, onStep, right }: {
  step: 1 | 2; done?: boolean; title: string; sub: string; canPlan: boolean; onStep: (s: 1 | 2) => void; right: preact.ComponentChildren;
  /** Given once there is an adventure: its name can be changed in place. */
  onRename?: (name: string) => void;
}) {
  return (
    <div class="steps" data-tour="prep-steps">
      <div class="ttl">{onRename ? <EditableTitle value={title} onSave={onRename} label="Rename this adventure" /> : <b>{title}</b>}{sub}</div>
      <button class={`step ${step === 1 ? "on" : canPlan ? "done" : ""}`} onClick={() => onStep(1)}><i>{step === 1 || !canPlan ? 1 : "✓"}</i>Adventure</button>
      <button class={`step ${step === 2 && !done ? "on" : step === 2 ? "done" : ""}`} disabled={!canPlan} onClick={() => onStep(2)}><i>{done ? "✓" : 2}</i>Plan</button>
      <span class={`step state ${done ? "on" : ""}`}><i>{done ? "✓" : 3}</i>Ready to play</span>
      <span class="sp" />
      {right}
    </div>
  );
}

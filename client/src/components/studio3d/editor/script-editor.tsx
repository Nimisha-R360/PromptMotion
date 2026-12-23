import { useEffect, useRef } from "react";
import * as monaco from "monaco-editor/editor/editor.api";
import "monaco-editor/languages/definitions/javascript/register";
import { javascriptDefaults, ScriptTarget } from "monaco-editor/languages/features/typescript/register";
import EditorWorker from "monaco-editor/editor/editor.worker?worker";
import TsWorker from "monaco-editor/languages/features/typescript/ts.worker?worker";
import { LIMITS } from "@backend/lib/studio3d/scene-types";
import { TYPES } from "../engine/script-api";
import { useEditor, useEditorStore } from "./state";

/** 3D Studio · the code editor for an object's script (Monaco, loaded when it is first opened). */

let ready = false;
function setUp() {
  if (ready) return;
  ready = true;
  self.MonacoEnvironment = { getWorker: (_id, label) => (label === "javascript" || label === "typescript" ? new TsWorker() : new EditorWorker()) };
  // only what a script really has: no page, no network
  javascriptDefaults.setCompilerOptions({ allowJs: true, checkJs: true, noLib: false, lib: ["es2020"], target: ScriptTarget.ES2020, allowNonTsExtensions: true });
  // 1375, 1378: `await` at the top; 7044 and the like: hints about missing types
  javascriptDefaults.setDiagnosticsOptions({ noSuggestionDiagnostics: true });
  javascriptDefaults.addExtraLib(TYPES, "studio3d.d.ts");
}

export default function ScriptEditor({ id }: { id: string }) {
  const store = useEditorStore();
  const box = useRef<HTMLDivElement>(null);
  const code = useEditor((e) => e.scene.objects.find((o) => o.id === id)?.components.script?.code);
  const locked = useEditor((e) => e.locked);
  const editor = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);

  useEffect(() => {
    setUp();
    const first = store.getState().scene.objects.find((o) => o.id === id)?.components.script?.code ?? "";
    const dark = document.documentElement.classList.contains("dark");
    const e = monaco.editor.create(box.current!, { value: first, language: "javascript", theme: dark ? "vs-dark" : "vs", minimap: { enabled: false }, automaticLayout: true, fontSize: 13, tabSize: 2, scrollBeyondLastLine: false, fixedOverflowWidgets: true, padding: { top: 8 } });
    editor.current = e;
    const sub = e.onDidChangeModelContent(() => {
      const next = e.getValue().slice(0, LIMITS.script);
      const now = store.getState().scene.objects.find((o) => o.id === id)?.components.script;
      if (now && now.code !== next) store.getState().setComponent(id, "script", { ...now, code: next }, `script:${id}`);
    });
    return () => {
      editor.current = null;
      sub.dispose();
      e.getModel()?.dispose();
      e.dispose();
    };
  }, [id, store]);

  // changed from outside: undo, the agent
  useEffect(() => {
    const e = editor.current;
    if (e && code !== undefined && e.getValue().slice(0, LIMITS.script) !== code) e.setValue(code);
  }, [code]);
  useEffect(() => editor.current?.updateOptions({ readOnly: locked }), [locked]);

  return <div ref={box} className="h-full min-h-0 w-full" />;
}

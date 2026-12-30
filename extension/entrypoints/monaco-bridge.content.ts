export default defineContentScript({
  matches: ["https://leetcode.com/problems/*"],
  world: "MAIN",

  main() {
    console.log("[Ducky Bridge] Main-world script active");

    let activeEditor: any = null;
    let contentListener: { dispose: () => void } | null = null;
    let retryTimer: ReturnType<typeof setInterval> | null = null;
    let debounceTimer: ReturnType<typeof setTimeout> | undefined;

    function publishCode() {
      if (!activeEditor) return;

      const model = activeEditor.getModel();

      if (!model) return;

      window.postMessage(
        {
          source: "ducky-monaco-bridge",
          type: "DUCKY_CODE_UPDATE",
          payload: {
            code: activeEditor.getValue(),
            language: model.getLanguageId(),
            lineCount: model.getLineCount(),
          },
        },
        window.location.origin,
      );
    }

    function connectToMonaco() {
      const monaco = (window as any).monaco;
      const editors = monaco?.editor?.getEditors?.() ?? [];

      // Prefer a real code editor over an empty plaintext editor.
      const editor = editors.find((item: any) => {
        const model = item.getModel();

        return (
          model &&
          model.getLanguageId() !== "plaintext" &&
          model.getValue().trim().length > 0
        );
      });

      if (!editor) return false;

      if (activeEditor === editor) return true;

      contentListener?.dispose();

      activeEditor = editor;
      contentListener = editor.onDidChangeModelContent(() => {
        if (debounceTimer !== undefined){
            clearTimeout(debounceTimer);
        }
        debounceTimer = setTimeout(publishCode, 300);
      });

      publishCode();

      console.log("[Ducky Bridge] Connected to editor:", {
        language: editor.getModel()?.getLanguageId(),
        lines: editor.getModel()?.getLineCount(),
      });

      return true;
    }

    // LeetCode may initialize Monaco after the content script runs.
    retryTimer = setInterval(() => {
      if (connectToMonaco() && retryTimer) {
        clearInterval(retryTimer);
        retryTimer = null;
      }
    }, 1000);

    connectToMonaco();
  },
});

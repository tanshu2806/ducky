export default defineContentScript({
  matches: ["https://leetcode.com/problems/*"],

  main() {
    console.log("[Ducky] LeetCode content script active");

    let lastProblemSnapshot = "";
    let lastResultSnapshot = "";
    let debounceTimer: ReturnType<typeof setTimeout> | undefined;

    function detectProblem() {
      const title =
        document.querySelector("h1")?.textContent?.trim() || "Unknown problem";

      const labels = ["Easy", "Medium", "Hard"];

      const difficultyElement = Array.from(
        document.querySelectorAll("span, div, button"),
      ).find((element) => {
        const text = element.textContent?.trim();
        const rect = element.getBoundingClientRect();

        return labels.includes(text || "") && rect.width > 0 && rect.height > 0;
      });

      const languagePattern =
        /^(Python3?|JavaScript|TypeScript|Java|C\+\+|C|C#|Go|Rust|Kotlin|Swift|Ruby|PHP)$/i;

      const languageElement = Array.from(
        document.querySelectorAll('button, [role="button"]'),
      ).find((element) =>
        languagePattern.test(element.textContent?.trim() || ""),
      );

      return {
        title,
        difficulty: difficultyElement?.textContent?.trim() || "Unknown",
        language: languageElement?.textContent?.trim() || "Unknown",
        url: window.location.href,
      };
    }

    function sendProblemUpdate() {
      const payload = detectProblem();
      const snapshot = JSON.stringify(payload);

      if (snapshot === lastProblemSnapshot) return;

      lastProblemSnapshot = snapshot;

      browser.runtime
        .sendMessage({
          type: "DUCKY_PROBLEM_UPDATE",
          payload,
        })
        .catch((error) => {
          console.debug("[Ducky] Problem message:", error);
        });

      console.log("[Ducky] Problem detected:", payload);
    }

    function detectResult() {
      const selectors = [
        '[data-e2e-locator="submission-result"]',
        '[data-e2e-locator*="result"]',
        '[class*="submission-result"]',
        '[class*="SubmissionResult"]',
        '[class*="result-container"]',
        '[class*="resultContainer"]',
        '[role="alert"]',
      ];

      const candidates = Array.from(
        document.querySelectorAll(selectors.join(",")),
      )
        .filter((element) => {
          const rect = element.getBoundingClientRect();
          const text = element.textContent?.trim() || "";

          return (
            rect.width > 0 &&
            rect.height > 0 &&
            text.length > 0 &&
            text.length < 5000
          );
        })
        .map((element) => element.textContent?.trim() || "")
        .filter(Boolean)
        .sort((a, b) => a.length - b.length);

      const resultText = candidates.find((text) =>
        /\b(Accepted|Wrong Answer|Runtime Error|Compile Error|Compilation Error|Time Limit Exceeded|Memory Limit Exceeded|Output Limit Exceeded|Pending|Judging)\b/i.test(
          text,
        ),
      );

      if (!resultText) return;

      let status: string | null = null;

      if (/\bAccepted\b/i.test(resultText)) {
        status = "Accepted";
      } else if (/\bWrong Answer\b/i.test(resultText)) {
        status = "Wrong Answer";
      } else if (/\bRuntime Error\b/i.test(resultText)) {
        status = "Runtime Error";
      } else if (/\b(Compile Error|Compilation Error)\b/i.test(resultText)) {
        status = "Compilation Error";
      } else if (/\bTime Limit Exceeded\b/i.test(resultText)) {
        status = "Time Limit Exceeded";
      } else if (/\bMemory Limit Exceeded\b/i.test(resultText)) {
        status = "Memory Limit Exceeded";
      } else if (/\bOutput Limit Exceeded\b/i.test(resultText)) {
        status = "Output Limit Exceeded";
      } else if (/\bJudging\b/i.test(resultText)) {
        status = "Judging";
      } else if (/\bPending\b/i.test(resultText)) {
        status = "Pending";
      }

      if (!status) return;

      const passedMatch = resultText.match(
        /(\d+)\s*\/\s*(\d+)\s*(?:test cases?|tests?)/i,
      );

      const payload = {
        status,
        passed: passedMatch ? Number(passedMatch[1]) : null,
        total: passedMatch ? Number(passedMatch[2]) : null,
        details: resultText.slice(0, 1200),
        timestamp: Date.now(),
      };

      // Ignore unchanged results to avoid flooding the side panel.
      const snapshot = JSON.stringify({
        status: payload.status,
        passed: payload.passed,
        total: payload.total,
        details: payload.details,
      });

      if (snapshot === lastResultSnapshot) return;

      lastResultSnapshot = snapshot;

      browser.runtime
        .sendMessage({
          type: "DUCKY_RESULT_UPDATE",
          payload,
        })
        .catch((error) => {
          console.debug("[Ducky] Result message:", error);
        });

      console.log("[Ducky] Result detected:", payload);
    }

    // Receive Monaco updates from the MAIN-world bridge.
    window.addEventListener("message", (event) => {
      if (event.source !== window) return;

      const message = event.data;

      if (
        message?.source !== "ducky-monaco-bridge" ||
        message?.type !== "DUCKY_CODE_UPDATE"
      ) {
        return;
      }

      browser.runtime
        .sendMessage({
          type: "DUCKY_CODE_UPDATE",
          payload: message.payload,
        })
        .catch((error) => {
          console.debug("[Ducky] Code message:", error);
        });

      console.log("[Ducky] Code synced:", {
        language: message.payload.language,
        lines: message.payload.lineCount,
      });
    });

    const observer = new MutationObserver(() => {
      if (debounceTimer !== undefined) {
        clearTimeout(debounceTimer);
      }

      debounceTimer = setTimeout(() => {
        sendProblemUpdate();
        detectResult();
      }, 500);
    });

    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      characterData: true,
    });

    sendProblemUpdate();
    detectResult();
  },
});

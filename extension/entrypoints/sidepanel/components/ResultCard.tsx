import { useState } from 'react';
import { type ResultInfo, isSettledResult } from '../../../utils/types';

interface ResultCardProps {
  result: ResultInfo | null;
  canRun: boolean;
  isRunning: boolean;
  onRun: () => void;
  onHighlightLine: (line: number, note: string) => void;
}

export function ResultCard({
  result,
  canRun,
  isRunning,
  onRun,
  onHighlightLine,
}: ResultCardProps) {
  const [showRaw, setShowRaw] = useState(false);

  const toneClass = !result
    ? 'result-status'
    : result.status === 'Accepted'
      ? 'result-success'
      : isSettledResult(result.status)
        ? 'result-error'
        : 'result-status';

  const hasStructured = Boolean(
    result &&
      (result.input ||
        result.expected ||
        result.output ||
        result.stdout ||
        result.errorMessage ||
        result.errorLine),
  );

  return (
    <section className="result-card">
      <div className="result-heading">
        <h3>Execution Result</h3>
        <div className="result-heading-right">
          <span className={toneClass}>{result?.status || 'Waiting'}</span>
          {canRun && (
            <button
              type="button"
              className="run-button"
              onClick={onRun}
              disabled={isRunning}
            >
              {isRunning ? 'Running...' : 'Run'}
            </button>
          )}
        </div>
      </div>

      {result ? (
        <>
          <div className="result-badges">
            {result.passed !== null && result.total !== null && (
              <span className="meta-pill">
                {result.passed}/{result.total} passed
              </span>
            )}
            {result.runtime && (
              <span className="meta-pill">⚡ {result.runtime}</span>
            )}
            {result.memory && (
              <span className="meta-pill">🧠 {result.memory}</span>
            )}
            {result.errorLine && (
              <button
                type="button"
                className="meta-pill error-line-pill"
                onClick={() =>
                  onHighlightLine(
                    result.errorLine!,
                    result.errorMessage?.slice(0, 72) ||
                      `${result.status} on line ${result.errorLine}`,
                  )
                }
              >
                📍 Line {result.errorLine}
              </button>
            )}
          </div>

          {result.errorMessage && (
            <div className="result-error-box">{result.errorMessage}</div>
          )}

          {hasStructured ? (
            <div className="result-grid">
              {result.input && (
                <div className="result-field">
                  <span className="result-field-label">Input</span>
                  <pre className="result-field-value">{result.input}</pre>
                </div>
              )}
              {result.output && (
                <div className="result-field">
                  <span className="result-field-label">Output</span>
                  <pre className="result-field-value">{result.output}</pre>
                </div>
              )}
              {result.expected && (
                <div className="result-field">
                  <span className="result-field-label">Expected</span>
                  <pre className="result-field-value">{result.expected}</pre>
                </div>
              )}
              {result.stdout && (
                <div className="result-field">
                  <span className="result-field-label">Stdout</span>
                  <pre className="result-field-value">{result.stdout}</pre>
                </div>
              )}
            </div>
          ) : (
            <pre className="result-details">{result.details}</pre>
          )}

          {hasStructured && result.details && (
            <button
              type="button"
              className="mini-link raw-toggle"
              onClick={() => setShowRaw((prev) => !prev)}
            >
              {showRaw ? 'Hide raw output' : 'Show raw output'}
            </button>
          )}

          {hasStructured && showRaw && (
            <pre className="result-details">{result.details}</pre>
          )}
        </>
      ) : (
        <p className="result-empty">
          Run or submit your solution to see structured results here.
        </p>
      )}
    </section>
  );
}

import { useState } from 'react';
import { formatTimeAgo } from '../../../utils/parsers';
import type { HistoryEntry } from '../../../utils/types';

interface HistoryViewProps {
  entries: HistoryEntry[];
  onUpdate: (
    problemId: string,
    patch: Partial<Pick<HistoryEntry, 'notes' | 'complexity' | 'solved'>>,
  ) => void;
  onRemove: (problemId: string) => void;
  onClearAll: () => void;
  onOpenProblem: (slug: string) => void;
}

type Filter = 'all' | 'solved' | 'unsolved';

export function HistoryView({
  entries,
  onUpdate,
  onRemove,
  onClearAll,
  onOpenProblem,
}: HistoryViewProps) {
  const [filter, setFilter] = useState<Filter>('all');
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const solvedCount = entries.filter((e) => e.solved).length;
  const filtered = entries.filter((e) => {
    if (filter === 'solved') return e.solved;
    if (filter === 'unsolved') return !e.solved;
    return true;
  });

  return (
    <section className="history-section">
      <div className="history-summary">
        <div>
          <span className="section-label">PRACTICE HISTORY</span>
          <h3>
            {solvedCount} / {entries.length} solved
          </h3>
        </div>
        {entries.length > 0 && (
          <button
            type="button"
            className="mini-link danger-link"
            onClick={onClearAll}
          >
            Clear all
          </button>
        )}
      </div>

      <div className="mode-toggle" role="tablist" aria-label="History filter">
        {(['all', 'solved', 'unsolved'] as Filter[]).map((f) => (
          <button
            key={f}
            type="button"
            className={`mode-chip ${filter === f ? 'active' : ''}`}
            onClick={() => setFilter(f)}
          >
            {f[0]!.toUpperCase() + f.slice(1)}
          </button>
        ))}
      </div>

      {filtered.length === 0 ? (
        <div className="history-empty">
          <p>
            {entries.length === 0
              ? 'Open or solve a problem on LeetCode and Ducky will save it here automatically.'
              : 'No problems match this filter yet.'}
          </p>
        </div>
      ) : (
        <div className="history-list">
          {filtered.map((entry) => {
            const expanded = expandedId === entry.problemId;
            return (
              <article key={entry.problemId} className="history-item">
                <div className="history-item-head">
                  <button
                    type="button"
                    className="history-title-btn"
                    onClick={() =>
                      setExpandedId(expanded ? null : entry.problemId)
                    }
                  >
                    <span className="history-status-icon">
                      {entry.solved ? '✅' : '🕒'}
                    </span>
                    <span className="history-title">{entry.title}</span>
                  </button>
                  <button
                    type="button"
                    className="mini-link"
                    onClick={() => onOpenProblem(entry.problemId)}
                  >
                    Open
                  </button>
                </div>

                <div className="history-meta">
                  <span
                    className={`difficulty-pill difficulty-${entry.difficulty.toLowerCase()}`}
                  >
                    {entry.difficulty}
                  </span>
                  {entry.language !== 'Unknown' && (
                    <span className="meta-pill">{entry.language}</span>
                  )}
                  <span className="meta-pill">
                    {entry.attempts} run{entry.attempts === 1 ? '' : 's'}
                  </span>
                  <span className="history-time">
                    {formatTimeAgo(entry.lastVisitedAt)}
                  </span>
                </div>

                {expanded && (
                  <div className="history-details">
                    <label className="settings-label">
                      Time / Space complexity
                    </label>
                    <input
                      type="text"
                      className="settings-input"
                      placeholder="e.g. O(n) time, O(n) space"
                      value={entry.complexity}
                      onChange={(e) =>
                        onUpdate(entry.problemId, {
                          complexity: e.target.value,
                        })
                      }
                    />

                    <label className="settings-label notes-label">
                      Key takeaway / notes
                    </label>
                    <textarea
                      className="settings-textarea"
                      rows={3}
                      placeholder="Write the key insight or pitfall to remember..."
                      value={entry.notes}
                      onChange={(e) =>
                        onUpdate(entry.problemId, { notes: e.target.value })
                      }
                    />

                    <div className="history-item-actions">
                      <button
                        type="button"
                        className="mini-link"
                        onClick={() =>
                          onUpdate(entry.problemId, { solved: !entry.solved })
                        }
                      >
                        Mark {entry.solved ? 'unsolved' : 'solved'}
                      </button>
                      <button
                        type="button"
                        className="mini-link danger-link"
                        onClick={() => onRemove(entry.problemId)}
                      >
                        Remove
                      </button>
                    </div>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}

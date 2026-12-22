import React, { useCallback, useEffect, useRef, useState, type ComponentProps } from 'react';
import { FloorRenderer } from './FloorRenderer';

type Snapshot = Record<string, unknown>;
type StoryFloorProps = ComponentProps<typeof FloorRenderer> & {
  turnId: string;
  loadSnapshot: (turnId: string) => Promise<Snapshot | null>;
};

const emptySnapshot: Snapshot = {};

export const StoryFloor = React.memo(function StoryFloor({ turnId, loadSnapshot, ...floor }: StoryFloorProps) {
  if (floor.depth === 0) return <FloorRenderer {...floor} />;
  return <HistoricalFloor key={turnId} {...floor} turnId={turnId} loadSnapshot={loadSnapshot} />;
});

function HistoricalFloor({ turnId, loadSnapshot, ...floor }: StoryFloorProps) {
  const [expanded, setExpanded] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [failed, setFailed] = useState(false);
  const request = useRef<{ attempt: number; promise: Promise<Snapshot | null> } | null>(null);
  const initiallyCollapsed = floor.allowSandboxIframe === false;
  const allowWidgets = floor.allowSandboxIframe !== false || (initiallyCollapsed && expanded);
  const activateWidgets = useCallback(() => {
    if (initiallyCollapsed) setExpanded(true);
    setAttempt(current => current || 1);
  }, [initiallyCollapsed]);
  const shouldLoad = attempt > 0 && floor.enableRegex && allowWidgets;

  useEffect(() => {
    if (!shouldLoad) return;
    if (request.current?.attempt !== attempt) {
      request.current = { attempt, promise: Promise.resolve().then(() => loadSnapshot(turnId)) };
    }
    let subscribed = true;
    request.current.promise.then(
      value => { if (subscribed) setSnapshot(value ?? emptySnapshot); },
      () => { if (subscribed) setFailed(true); },
    );
    return () => { subscribed = false; };
  }, [turnId, loadSnapshot, attempt, shouldLoad]);

  return (
    <>
      <FloorRenderer
        {...floor}
        statData={snapshot ?? emptySnapshot}
        onUpdateStatData={undefined}
        allowSandboxIframe={allowWidgets}
        onActivateWidgets={floor.enableRegex && (allowWidgets || initiallyCollapsed) ? activateWidgets : undefined}
        widgetsReady={snapshot !== undefined}
      />
      {shouldLoad && failed && (
        <button
          className="btn"
          onClick={() => {
            setFailed(false);
            setAttempt(current => current + 1);
          }}
        >
          Retry Loading Floor Variables
        </button>
      )}
    </>
  );
}

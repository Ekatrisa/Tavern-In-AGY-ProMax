import { createHash, randomUUID } from 'node:crypto';
import type { SessionRuntime, TavernConfig, UserPersonaLibrary, UserPersonaChange } from './types.js';

// The old scalar fields remain the public projection, including for older plugin builds.
// Legacy libraries are materialized only on a write, never by opening the panel.
export function readUserPersonas(config: TavernConfig): UserPersonaLibrary {
  const active = {
    id: config.userPersonas?.activeId ?? 'original',
    name: config.userName || 'User',
    description: config.userPersona ?? '',
  };
  const saved = config.userPersonas;
  if (!saved) return { activeId: active.id, profiles: [active] };
  return {
    activeId: active.id,
    profiles: saved.profiles.map(profile => profile.id === active.id ? active : profile),
  };
}

export function personaRevision(value: UserPersonaLibrary): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export function activePersonaSignature(config: TavernConfig): string | undefined {
  // Ignore edits to *other* personas: they must not trigger re-injection.
  if (!config.userPersonas) return undefined;
  return createHash('sha256').update(JSON.stringify([config.userName, config.userPersona])).digest('hex');
}

export function changeUserPersona(config: TavernConfig, change: UserPersonaChange, revision?: string) {
  const library = readUserPersonas(config);
  if (revision !== personaRevision(library)) throw new Error('Persona list changed; please refresh and retry');
  let { profiles, activeId } = library;
  if (change.type !== 'create' && !profiles.some(p => p.id === change.id)) {
    throw new Error('This persona no longer exists');
  }
  if (change.type === 'create' || change.type === 'edit') {
    const name = change.name.trim();
    if (!name) throw new Error('Persona name cannot be empty');
    const profile = { name, description: change.description };
    if (change.type === 'create') {
      activeId = randomUUID();
      profiles = [...profiles, { id: activeId, ...profile }];
    } else {
      profiles = profiles.map(p => p.id === change.id ? { ...p, ...profile } : p);
    }
  } else if (change.type === 'activate') {
    activeId = change.id;
  } else {
    if (change.id === activeId) throw new Error('Switch to another persona before deleting the active one');
    profiles = profiles.filter(p => p.id !== change.id);
  }
  const active = profiles.find(p => p.id === activeId);
  if (!active) throw new Error('Active persona not found; please refresh and retry');
  return {
    userPersonas: { activeId, profiles },
    userName: active.name,
    userPersona: active.description,
    // Do not rewrite old story files just because the player switched personas.
    legacyUserName: config.legacyUserName || config.userName || 'User',
  };
}

// Only the existing one-turn shared handoff carries an outstanding persona.
export function captureTurnPersona(config: TavernConfig, storyKey: string): NonNullable<SessionRuntime['lastTurnPersona']> {
  return { storyKey, userName: config.userName || 'User', userPersona: config.userPersona ?? '', startedAt: Date.now() };
}

export function readTurnPersona(session: SessionRuntime, storyKey: string) {
  const persona = session.lastTurnPersona;
  // Bound abandoned turns without expiring an ordinary long generation or disk-write retry.
  // Allow empty string `""` when an explicit swipe / targetTurnId handoff is active.
  const hasHandoffInput =
    typeof session.lastUserInputForCommit === 'string' &&
    (session.lastUserInputForCommit.length > 0 ||
      Boolean(session.activeTargetTurnId) ||
      Boolean(session.activeIsSwipe));
  return hasHandoffInput && persona?.storyKey === storyKey && Date.now() - persona.startedAt <= 30 * 60_000
    ? persona : undefined;
}

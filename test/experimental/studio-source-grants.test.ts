import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConfigurationTarget, type Uri } from 'vscode';
import {
  issueStudioSourceGrant,
  isStudioSourceGrantExpired,
  type PendingStudioIntake,
  type PendingStudioSourceGrant,
} from '../../src/experimental/session-navigator/studio-source-grants';

vi.mock('vscode', () => ({ ConfigurationTarget: { Global: 1, Workspace: 2 } }));

const source = {
  fsPath: 'session.jsonl',
  toString: () => 'file:///session.jsonl',
} as Uri;

afterEach(() => vi.restoreAllMocks());

describe('Studio source grant issuance', () => {
  it('bounds pending grants and pending intakes independently in insertion order', () => {
    const grants = new Map<string, PendingStudioSourceGrant>();
    const intakes = new Map<string, PendingStudioIntake>();
    vi.spyOn(Date, 'now').mockReturnValue(1_000);
    const issueDropGrant = () => issueStudioSourceGrant({
      owner: 'reader', ownerEpoch: 'epoch', sourceKind: 'file', providerId: 'generic', uris: [source],
    }, grants, intakes, () => ConfigurationTarget.Global);

    const first = issueDropGrant();
    const firstIntake = grants.get(first.grant.grantId)?.intakeId;
    expect(firstIntake).toBeDefined();
    for (let count = 1; count < 32; count++) issueDropGrant();
    expect(grants.size).toBe(32);
    expect(intakes.size).toBe(32);

    const folder = issueStudioSourceGrant({
      owner: 'sessions', operationId: 'pick-folder', sourceKind: 'folder', providerId: 'generic', uris: [source],
    }, grants, intakes, () => ConfigurationTarget.Workspace);
    expect(folder.grant.settingsScope).toBe('workspace');
    expect(grants.get(folder.grant.grantId)).toMatchObject({ settingsTarget: ConfigurationTarget.Workspace });
    expect(grants.get(folder.grant.grantId)).not.toHaveProperty('intakeId');
    expect(grants.has(first.grant.grantId)).toBe(false);
    expect(intakes.get(firstIntake!)).toMatchObject({ owner: 'reader', epoch: 'epoch', authorized: false });

    const latest = issueDropGrant();
    const latestIntake = grants.get(latest.grant.grantId)?.intakeId;
    expect(grants.size).toBe(32);
    expect(intakes.size).toBe(32);
    expect(intakes.has(firstIntake!)).toBe(false);
    expect(intakes.get(latestIntake!)).toMatchObject({ message: { type: 'preview-uris', uris: ['file:///session.jsonl'] } });
  });

  it('retains entries exactly at the lifetime boundary and removes them after it', () => {
    const grants = new Map<string, PendingStudioSourceGrant>();
    const intakes = new Map<string, PendingStudioIntake>();
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000);
    const issue = () => issueStudioSourceGrant({
      owner: 'reader', ownerEpoch: 'epoch', sourceKind: 'file', providerId: 'generic', uris: [source],
    }, grants, intakes, () => ConfigurationTarget.Global);
    const first = issue();
    const firstIntake = grants.get(first.grant.grantId)?.intakeId;
    expect(firstIntake).toBeDefined();

    now.mockReturnValue(301_000);
    expect(isStudioSourceGrantExpired(1_000)).toBe(false);
    issue();
    expect(grants.has(first.grant.grantId)).toBe(true);
    expect(intakes.has(firstIntake!)).toBe(true);

    now.mockReturnValue(301_001);
    expect(isStudioSourceGrantExpired(1_000)).toBe(true);
    issue();
    expect(grants.has(first.grant.grantId)).toBe(false);
    expect(intakes.has(firstIntake!)).toBe(false);
  });
});

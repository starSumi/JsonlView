import { randomUUID } from 'node:crypto';
import { isAbsolute, join } from 'node:path';
import type { AuthorizedSource, ContentLevel, SourceAuthorizer } from './contracts/session-catalog.js';
import { validSessionId } from './contracts/session-guards.js';
import { SessionDomainError } from './session-catalog/application/errors.js';
import { createSessionCatalogService } from './session-catalog/application/session-catalog-service.js';
import { createCodexSessionAdapter } from './session-catalog/infrastructure/codex-session-adapter.js';
import type { AcquireMetadataPathLease } from './session-catalog/infrastructure/metadata-path-lease.js';

export interface McpSessionSourceGrant {
  readonly sourceId: string;
  readonly rootPath: string;
  readonly contentLevel: ContentLevel;
}
export const SESSION_CONTENT_LEVELS = Object.freeze(['metadata', 'metadata-with-title', 'content'] as const);

/** Process-launch authority is deliberately separate from Host/Navigator registration. */
export function createProcessSessionCatalog(grants: readonly McpSessionSourceGrant[], options: { readonly acquireMetadataLease?: AcquireMetadataPathLease } = {}) {
  if (grants.length < 1 || grants.length > 16) throw new TypeError('Register between 1 and 16 session sources.');
  const principalKey = randomUUID();
  const scopes = new Map<string, AuthorizedSource>();
  const registrations = grants.map((grant) => {
    if (!validSessionId(grant.sourceId) || !isAbsolute(grant.rootPath) || /^[\\/]{2}/u.test(grant.rootPath)
      || !SESSION_CONTENT_LEVELS.includes(grant.contentLevel) || scopes.has(grant.sourceId)) {
      throw new TypeError('Each session source requires a unique opaque ID, absolute local root and explicit content level.');
    }
    const resolverKey = randomUUID();
    scopes.set(grant.sourceId, { sourceId: grant.sourceId, providerId: 'codex', contentLevel: grant.contentLevel,
      scopeRevision: randomUUID(), principalKey, resolverKey });
    return { sourceId: grant.sourceId, resolverKey, rootPath: grant.rootPath, metadataPath: join(grant.rootPath, 'state_5.sqlite') };
  });
  let closed = false;
  const authorizer: SourceAuthorizer = {
    async authorize(request) {
      const scope = scopes.get(request.sourceId);
      if (closed || !scope || SESSION_CONTENT_LEVELS.indexOf(scope.contentLevel) < SESSION_CONTENT_LEVELS.indexOf(request.requiredContentLevel)
        || (request.session && (request.session.sourceId !== scope.sourceId || request.session.providerId !== scope.providerId))) {
        throw new SessionDomainError('SOURCE_NOT_AUTHORIZED');
      }
      return scope;
    },
    async validate(scope) { return !closed && scopes.get(scope.sourceId) === scope; },
  };
  const adapter = createCodexSessionAdapter(registrations, options);
  const service = createSessionCatalogService({ authorizer, ...adapter });
  return { service, async close() { if (closed) return; closed = true; scopes.clear(); service.close(); await adapter.close(); } };
}

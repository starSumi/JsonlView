import type React from 'react';
import { createPortal } from 'react-dom';
import type { StudioReaderToolsPresentation } from './presentation';

export function StudioReaderToolsSurface({ tools, mcp, mcpContext, diagnostics, operations }: {
  readonly tools?: StudioReaderToolsPresentation | undefined;
  readonly mcp: React.ReactNode;
  readonly mcpContext?: React.ReactNode;
  readonly diagnostics: React.ReactNode;
  readonly operations?: React.ReactNode;
}): React.ReactNode {
  if (!tools?.isCurrent()) return null;
  return <>{tools.canUse('mcp') && tools.mcpHost ? createPortal(mcp, tools.mcpHost) : null}
    {tools.mcpContextHost ? createPortal(mcpContext, tools.mcpContextHost) : null}
    {tools.canUse('diagnostics') && tools.diagnosticsHost ? createPortal(diagnostics, tools.diagnosticsHost) : null}
    {tools.canUse('operations') && tools.operationsHost ? createPortal(operations, tools.operationsHost) : null}</>;
}

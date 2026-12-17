# Analyze

All issue requirements map to buildDiff, the existing workflow proposal fields filter and the approval card.
Store and billing remain the single source of truth. Generated office lines are not added to agent params;
derived total rows are excluded from proposed audit fields. Existing approval routes and permission/audit
helpers remain unchanged. Browser renders the normal card with a server-built diff and a stubbed queue;
the integration matrix approves through a real gate and real store separately.

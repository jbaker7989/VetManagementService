# Clarification
The supplied section 3 resolves the issue's open questions: admin staff only; display exactly the API projection, including workflow attribution. Machine audit scopes remain available only on the existing API and do not enable this staff screen. Anonymous local clients receive false capabilities; anonymous OIDC clients receive 401.

The existing API uses ascending sequence cursors. Section 3 explicitly directs the UI to preserve and label this order if it is oldest first. Therefore the literal issue phrase "newest first" is not met; the rest of that criterion is implemented. No API changes are made to resolve that product-policy difference.

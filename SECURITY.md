# Security and privacy

## Reporting

For a potential vulnerability, use the repository's **Security → Report a vulnerability** action if available. If unavailable, request a private contact channel from a maintainer without including details. Keep sensitive reports out of public issues and pull requests.

Include the affected revision, expected behavior, a minimal reproduction using invented data, and the impact. Omit credentials, session tokens, personal documents, account information and live request identifiers. Never test a report with another person's data.

## Accidental disclosure

1. Stop publishing the affected material. Revoke or rotate exposed credentials and check access using the provider's controls.
2. Notify maintainers privately with the affected paths and revisions. Avoid copying the payload into logs or comments.
3. Remove sensitive material from current files. Consider older commits, tags, pull requests, workflow logs, build artifacts and downloaded copies separately. Removing a file from the tip leaves earlier revisions accessible.
4. Coordinate any history change with maintainers and collaborators. Recheck the published tree and replace fixtures with synthetic equivalents.

## Contribution checks

Run `node scripts/check-public-files.mjs` on the staged tree before publishing. The check reports categories and locations. It cannot establish the origin of documents, identify every secret or inspect arbitrary image content. Manually review documents, binary assets and archive members. Keep operational records separate from source.

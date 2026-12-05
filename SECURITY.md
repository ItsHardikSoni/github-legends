# Security Policy

## Supported versions

GitHub Legends is maintained from the default branch. Security fixes should be
applied to the default branch and the deployed workflow.

## Reporting a vulnerability

Please report suspected vulnerabilities privately through GitHub Security
Advisories for this repository:

`https://github.com/ItsHardikSoni/github-legends/security/advisories/new`

Include:

- A description of the issue and potential impact
- Steps to reproduce or a proof of concept
- Affected files or workflow steps
- Suggested remediation, if available

Do not open a public issue for a vulnerability. Please allow reasonable time
for maintainers to investigate and release a fix before public disclosure.

## Security guidance

- Never commit GitHub tokens or other credentials.
- Use the automatically provided `GITHUB_TOKEN` for scheduled workflows.
- Keep workflow permissions limited to repository contents write access.
- Do not add private repository or private activity collection.
- Validate and sanitize data before adding it to generated README content.

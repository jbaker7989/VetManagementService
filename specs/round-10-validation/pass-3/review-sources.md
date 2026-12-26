# Third-pass external source

GitHub's [Managing environments for deployment](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments), “Creating an environment”, step 5, accessed 2026-12-26: “Environment names are not case sensitive.” This supports treating reusable workflow inputs `Production` and `PRODUCTION` as aliases of the same GitHub production environment, while the workflow's Bash comparison remains case-sensitive.

The shell behavior was executed locally from the checked-in workflow, with synthetic values and no remote deployment. No GitHub settings or environment configuration was accessed or changed.

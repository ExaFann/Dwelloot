# 0003: Deploy the API from GitHub Actions, signed in with OIDC

Date: 2026-12-12

## Context

The repo had CI but no CD. The API was deployed by hand: `dotnet publish`, zip the output, then
`az webapp deploy`. The client was on Netlify, but Netlify was building an old branch, not `main`.
On 2026-12-12 a release went half way: the API was new and the client was old. A manual step is easy
to forget, so the API deploy should run by itself when `main` changes.

The app is `dwelloot-api-exa` in the resource group `dwelloot-rg`: Azure App Service on Linux with
.NET 10. It applies EF migrations on startup.

A workflow that deploys must sign in to Azure. How it signs in is the real decision here, because
the repo is public and the workflow can change production.

One fact limits the choice. This app has **basic authentication turned off** for deployments. The
setting was read on 2026-12-12 (`basicPublishingCredentialsPolicies/scm`, `allow` is `false`).

## Options

1. **Publish profile.** Download a file from the Azure portal, save it as one GitHub secret, and give
   it to `azure/webapps-deploy`.
   - Setup is one step.
   - The file holds a user name and a password that do not expire. Anyone who gets a copy can deploy
     until someone resets it by hand.
   - Microsoft's guide says a publish profile needs basic authentication. So this option means
     turning that setting back on, which makes the app less safe than it is today.
2. **OIDC (OpenID Connect) with `azure/login`.** Azure is told once to trust this repository's `main`
   branch. On each run GitHub gives the job a token that lives a few minutes, and Azure swaps it for
   a short login.
   - No password is stored anywhere. The three GitHub secrets hold IDs only.
   - Azure refuses the token from any other repository or branch.
   - Setup is longer: an app registration, a role and a federated credential, once.
   - Microsoft's guide recommends this way.
3. **A service principal with a client secret.** Like option 2, but with a stored password that
   expires and must be renewed. It has the cost of both other options.
4. **Let the Azure portal write the workflow** (Deployment Center). It creates the identity and the
   secrets by itself. But it commits its own workflow file straight to `main`, with no tests and no
   health check, and with secret names it picks itself.

## Decision

Option 2: OIDC.

- The workflow is `.github/workflows/deploy-api.yml`. It runs on a push to `main` that changes
  `API/`, and it can be started by hand.
- Steps: check out, set up .NET 10, `dotnet test`, `dotnet publish`, sign in with `azure/login`,
  deploy with `azure/webapps-deploy`, then ask `/health` until it answers 200. If it does not answer
  200 in about five minutes, the job fails.
- Both Azure actions are official Microsoft actions. They are pinned to a commit, and Dependabot
  keeps the pins up to date.
- The identity gets the role **Website Contributor** on this one app, and nothing else. This is the
  role Microsoft's guide uses.
- The federated credential trusts one subject: `repo:ExaFann/Dwelloot:ref:refs/heads/main`. A run
  from another branch cannot sign in.
- The three secrets are `AZURE_CLIENT_ID`, `AZURE_TENANT_ID` and `AZURE_SUBSCRIPTION_ID`.

Why not option 1, which is simpler: it only works if basic authentication is turned on again, and it
puts a password that never expires next to a public repo. The extra setup for OIDC is done once.

## Consequences

- Merging to `main` is now the release for the API. Nobody has to remember a deploy command.
- The client is released by Netlify, which now builds `main`. The two parts still deploy
  separately, so for a few minutes one can be newer than the other. An API change that breaks the old
  client still needs care: release the API change in a way the old client can live with.
- The deploy runs the tests again, so a release takes a few minutes longer. In return a failing test
  stops the deploy.
- A migration that fails on startup shows up as a failed `/health` check, so the job goes red. The
  app is then down until someone fixes it. There is no automatic rollback.
- `/health` proves that the app is up and can reach the database. It does not prove that the new
  code is the one answering, because the endpoint returns no version.
- The workflow does nothing until the one-time setup below is done. Until then the sign-in step
  fails and nothing is deployed.
- The manual `az webapp deploy` still works as a fallback.

### One-time setup

The owner does this once, in PowerShell, signed in with `az login` and `gh auth login`. The commands
follow Microsoft's guide,
[Deploy to App Service by using GitHub Actions](https://learn.microsoft.com/en-us/azure/app-service/deploy-github-actions).

```powershell
# 1. Create the identity. $appId is the client ID.
$appId = az ad app create --display-name dwelloot-github-deploy --query appId -o tsv
$spId = az ad sp create --id $appId --query id -o tsv

# 2. Let it deploy to this one app.
$scope = az webapp show --resource-group dwelloot-rg --name dwelloot-api-exa --query id -o tsv
az role assignment create --role "Website Contributor" --assignee-object-id $spId --assignee-principal-type ServicePrincipal --scope $scope

# 3. Trust the main branch of this repository.
'{"name":"github-main","issuer":"https://token.actions.githubusercontent.com","subject":"repo:ExaFann/Dwelloot:ref:refs/heads/main","audiences":["api://AzureADTokenExchange"]}' | Set-Content credential.json
az ad app federated-credential create --id $appId --parameters credential.json
Remove-Item credential.json

# 4. Save the three IDs as repository secrets.
gh secret set AZURE_CLIENT_ID --repo ExaFann/Dwelloot --body $appId
gh secret set AZURE_TENANT_ID --repo ExaFann/Dwelloot --body (az account show --query tenantId -o tsv)
gh secret set AZURE_SUBSCRIPTION_ID --repo ExaFann/Dwelloot --body (az account show --query id -o tsv)
```

Then start the first deploy by hand: `gh workflow run deploy-api.yml --ref main`.

If the sign-in fails, the `azure/login` log prints the subject it sent. It must be the same text as
the subject in step 3.

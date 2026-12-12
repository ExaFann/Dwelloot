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
   - Setup is longer: an identity, a role and a federated credential, once.
   - Microsoft's guide recommends this way.
   - The identity can be an app registration or a user-assigned managed identity. The workflow is
     the same for both.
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
  deploy with `azure/webapps-deploy`, then ask `/health` until it answers 200 and names the commit
  that was deployed. If it does not in about five minutes, the job fails.
- `/health` has a small body, `{"commit":"<id>"}`. The build stamps the commit into the assembly
  (`SourceRevisionId`) and `API/Hosting/BuildInfo.cs` reads it back. The body still says nothing
  about why a check failed.
- Both Azure actions are official Microsoft actions. They are pinned to a commit, and Dependabot
  keeps the pins up to date.
- The identity is a **user-assigned managed identity**, `dwelloot-github-deploy`, in the resource
  group `dwelloot-rg`. The subscription sits in a university directory that does not let its users
  create app registrations (`az ad app create` answered "Insufficient privileges" on 2026-12-12). A
  managed identity is an Azure resource in the owner's own resource group, so it needs no directory
  permission.
- The identity gets the role **Website Contributor** on this one app, and nothing else. This is the
  role Microsoft's guide uses.
- The federated credential trusts one subject:
  `repo:ExaFann@170183322/Dwelloot@1312747275:ref:refs/heads/main`. A run from another branch cannot
  sign in. The two numbers are the IDs of the GitHub account and of the repository. GitHub puts them
  in the subject, and they stay the same when a name changes. The older form without the numbers,
  `repo:ExaFann/Dwelloot:ref:refs/heads/main`, was tried first and Azure refused it
  (`AADSTS700213`).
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
- A green run means the new build is live. At first the check only looked for a 200, and the first
  green run, on 2026-12-12, showed why that is not enough. The check passed in one second, answered
  by the old process. The new process was ready 55 seconds later. That is why `/health` now names
  the commit and the workflow waits for it.
- The deploy replaces the files while the old process is still running. In the gap before the new
  process takes over, about a minute, the old process can answer 500. On 2026-12-12 login, refresh
  and logout did, and they were fine again afterwards. The workflow now waits for the gap to end,
  but the gap is still there. Closing it needs a deployment slot, which the Basic plan does not have.
- A manual run that deploys the commit that is already live passes at once, because the old process
  names the same commit.
- Anyone can read which commit is live. The repository is public, so this is not a secret.
- The identity lives in `dwelloot-rg`. Deleting the resource group deletes it, and the deploy then
  fails at the sign-in step.
- The manual `az webapp deploy` still works as a fallback.

### One-time setup

This was done on 2026-12-12. It is written down so it can be done again, for example in a new
subscription. Run it in PowerShell, signed in with `az login` and `gh auth login`. Azure asks for a
fresh sign-in with MFA before it creates the identity.

```powershell
# 1. Create the identity in the app's resource group.
az provider register --namespace Microsoft.ManagedIdentity --wait
az identity create --name dwelloot-github-deploy --resource-group dwelloot-rg --location australiaeast
$principalId = az identity show --name dwelloot-github-deploy --resource-group dwelloot-rg --query principalId -o tsv
$clientId = az identity show --name dwelloot-github-deploy --resource-group dwelloot-rg --query clientId -o tsv

# 2. Let it deploy to this one app.
$scope = az webapp show --resource-group dwelloot-rg --name dwelloot-api-exa --query id -o tsv
az role assignment create --role "Website Contributor" --assignee-object-id $principalId --assignee-principal-type ServicePrincipal --scope $scope

# 3. Trust the main branch of this repository. The subject holds the account ID and the repo ID.
$ownerId = gh api repos/ExaFann/Dwelloot --jq .owner.id
$repoId = gh api repos/ExaFann/Dwelloot --jq .id
$subject = "repo:ExaFann@${ownerId}/Dwelloot@${repoId}:ref:refs/heads/main"
az identity federated-credential create --name github-main --identity-name dwelloot-github-deploy --resource-group dwelloot-rg --issuer "https://token.actions.githubusercontent.com" --subject $subject --audiences "api://AzureADTokenExchange"

# 4. Save the three IDs as repository secrets.
gh secret set AZURE_CLIENT_ID --repo ExaFann/Dwelloot --body $clientId
gh secret set AZURE_TENANT_ID --repo ExaFann/Dwelloot --body (az account show --query tenantId -o tsv)
gh secret set AZURE_SUBSCRIPTION_ID --repo ExaFann/Dwelloot --body (az account show --query id -o tsv)
```

Then start a deploy by hand: `gh workflow run deploy-api.yml --ref main`.

If the sign-in fails, the `azure/login` log prints the subject it sent. It must be the same text as
the subject in step 3.

In Git Bash, set `MSYS_NO_PATHCONV=1` first. Without it the shell turns the `--scope` value, which
starts with `/subscriptions/`, into a Windows file path, and Azure answers "MissingSubscription".

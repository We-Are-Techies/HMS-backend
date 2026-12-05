# HMS on one EC2 instance

This setup runs Nginx, NestJS, and MongoDB as three containers on Amazon Linux 2023. GitHub builds the images so the EC2 host does not compile either app. Successful image publishes after pushes to main trigger the backend deployment automatically. Manual deployment remains available for an explicit pair of image digests.

## Cost and access

Start with a Free Tier-eligible `t3.micro`, subject to the account's offer, available credits, and region. The template selects Standard CPU credits, one encrypted 20 GiB gp3 root disk, and one public IPv4 address. It does not create a NAT gateway or load balancer. EC2, public IPv4, EBS, registry storage, backups, domain registration, and GitHub Actions usage can incur charges. Configure an AWS Budget and review ECR storage regularly. An alert does not stop charges. Parameter Store Standard with standard throughput has no additional Parameter Store charge.

One server is a single point of failure. A micro instance has limited memory. Monitor memory, swap, disk, CPU credits, and latency under a realistic workload. Keep at least the previous working image pair in ECR and schedule MongoDB image updates so the pinned digest receives security fixes. Keep encrypted backups off the host and verify a restore before storing patient records. The database volume is on the EC2 root disk and deleting or replacing the instance can delete that disk.

The security group accepts public IPv4 HTTP on port 80. SSH and the MongoDB port are closed. HTTP does not encrypt traffic, so use this endpoint for synthetic-data demos only. Existing patient lookup endpoints return patient details without authentication. Use synthetic data until those endpoints require appropriate authorization and their response fields have been reviewed.

## Provision AWS resources

1. Choose the AWS region and an existing VPC and public subnet with an internet gateway route.
2. Create or reuse the GitHub Actions IAM OIDC provider with issuer `https://token.actions.githubusercontent.com` and audience `sts.amazonaws.com`.
3. Create the CloudFormation stack using a profile with provisioning permission. Set the shell variables referenced below to your environment values.

   ```bash
   aws cloudformation deploy --region "$AWS_REGION" --stack-name hms \
     --template-file deploy/aws/infrastructure.yaml --capabilities CAPABILITY_IAM \
     --parameter-overrides VpcId="$VPC_ID" PublicSubnetId="$SUBNET_ID" \
       GithubOidcProviderArn="$GITHUB_OIDC_ARN" \
       FrontendGithubRepo="$FRONTEND_GITHUB_REPO" BackendGithubRepo="$BACKEND_GITHUB_REPO"
   ```

4. Copy the stack's `PublicIp` output. If the instance is stopped and started, confirm the address again.
5. Check that the host appears online in Systems Manager before dispatching a deployment.

For an existing HTTPS stack, update it with this template and preview the change set. The security group should switch to port 80 without replacing the EC2 instance. For GitHub repositories using immutable OIDC subjects, set the optional owner and repository IDs in the same update. For the We-Are-Techies repositories, use `GithubOwnerId=359762344`, `FrontendGithubRepoId=1465443115`, and `BackendGithubRepoId=1465490844`. The trust policies continue to require the exact repository and the existing branch or environment.

## Configure Parameter Store

In the same region, create one **Standard SecureString** named `<ParameterPrefix>/config` using the default `aws/ssm` key. Use the `ParameterPrefix` stack output verbatim.

The JSON keys are `JWT_SECRET`, `MONGO_ROOT_PASSWORD`, `MONGO_APP_PASSWORD`, `ADMIN_DEFAULT_EMAIL`, `ADMIN_DEFAULT_PASSWORD`, and `ADMIN_DEFAULT_NAME`. Generate three distinct values with `openssl rand -hex 32` for the JWT and MongoDB credentials. Choose a disposable admin password with at least 16 characters. Keep these values out of Git and GitHub variables.

The application seeds the first admin only when the admin collection is empty. MongoDB initialization variables apply to a new volume. To rotate database credentials, update the database users and the parameters in a coordinated maintenance window. Merely changing a Parameter Store value does not rotate an existing database user.

## Configure GitHub and release

| Where | GitHub repository or environment variable | Value |
| --- | --- | --- |
| Both repos | `AWS_REGION` | Stack region |
| Frontend repo | `AWS_PUBLISH_ROLE_ARN` | `FrontendPublishRole` |
| Frontend repo | `ECR_REPOSITORY` | `FrontendRepository` |
| Backend repo | `AWS_PUBLISH_ROLE_ARN` | `BackendPublishRole` |
| Backend repo | `ECR_REPOSITORY` | `BackendRepository` |
| Backend repo | `HMS_FRONTEND_ECR_REPOSITORY` | `FrontendRepository` |
| Backend production environment | `AWS_DEPLOY_ROLE_ARN` | `ProductionDeployRole` |
| Backend production environment | `HMS_INSTANCE_ID` | `InstanceId` |
| Backend production environment | `HMS_PARAMETER_PREFIX` | `ParameterPrefix` |

Create the backend GitHub environment named `production`. Allow deployments from `main` only and require a reviewer if your GitHub plan supports it. Protect both `main` branches and require the CI check before merging. The production role can run shell commands on the target host, so limit who can edit or dispatch the production workflow.

After merging the workflows and Dockerfiles into both `main` branches, run each CI workflow if an initial image has not been published. Each workflow runs `npm ci`, lint, and the app build. Successful main builds publish immutable ECR images. There is no test suite step. Add the frontend Actions secret `HMS_BACKEND_DISPATCH_TOKEN` using an expiring, fine-grained GitHub token scoped to the backend repository with **Contents: Read and write**. The frontend publish job uses it to send a repository dispatch. The backend uses its own successful main CI run as a trigger. Apply the updated CloudFormation template to grant the deploy role read access to image metadata in its two ECR repositories. Preview the change set and verify it does not replace EC2.

Automatic deployments use the latest published commit image from each ECR repository at deploy time. Build and publish both images at least once. The deploy job logs the resolved image pair and serializes releases. Existing GitHub `production` environment approval rules still apply. To select exact digests for a manual release or rollback, use **Deploy HMS to EC2 → Run workflow** and paste the two digests from the publish summaries.

The workflow sends the versioned Ansible playbook to the instance over Systems Manager Run Command. Ansible configures Docker, pulls the two selected images, starts the services, and checks HTTP through Nginx. It does not print parameter values. Verify the homepage, admin login, registration, and record retrieval at `http://<PublicIp>` using synthetic data.

### Database migrations

TypeORM schema synchronization is disabled. In the EC2 stack, startup migrations are also disabled. Ansible checks that the selected backend image includes the compiled migration data source, waits for MongoDB to be healthy, stops the current backend, then runs pending migrations in a disposable container using the selected image. The backend starts only after migrations succeed. Expect a brief API interruption while it is stopped.

Take a verified backup before deploying releases with destructive migrations. A failed migration leaves the backend stopped and can leave partial changes in MongoDB. Inspect the migration output and verify the database before retrying or restoring. A rollback needs a compatible previous image pair and does not revert database changes. The selected backend image must include the compiled migration data source.

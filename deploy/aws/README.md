# HMS on one EC2 instance

This setup runs Nginx, NestJS, and MongoDB as three containers on Amazon Linux 2023. GitHub builds the images so the EC2 host does not compile either app. Production deployment is a separate, manually dispatched workflow that takes the two image digests from the build summaries.

## Cost and access

Start with a Free Tier-eligible `t3.micro`, subject to the account's offer, available credits, and region. The template selects Standard CPU credits, one encrypted 20 GiB gp3 root disk, and one public IPv4 address. It does not create a NAT gateway or load balancer. EC2, public IPv4, EBS, registry storage, backups, domain registration, and GitHub Actions usage can incur charges. Configure an AWS Budget and review ECR storage regularly. An alert does not stop charges. Parameter Store Standard with standard throughput has no additional Parameter Store charge.

One server is a single point of failure. A micro instance has limited memory. Monitor memory, swap, disk, CPU credits, and latency under a realistic workload. Keep at least the previous working image pair in ECR and schedule MongoDB image updates so the pinned digest receives security fixes. Keep encrypted backups off the host and verify a restore before storing patient records. The database volume is on the EC2 root disk and deleting or replacing the instance can delete that disk.

The security group accepts public IPv4 HTTPS on port 443. SSH, plain HTTP, and the MongoDB port are closed. Existing patient lookup endpoints return patient details without authentication. Use synthetic data until those endpoints require appropriate authorization and their response fields have been reviewed.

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

4. Point the production DNS name at the stack's `PublicIp`. A stop/start can change this address. Update DNS after a change or explicitly allocate a stable address and account for its cost.
5. Check that the host appears online in Systems Manager before dispatching a deployment.

## Configure Parameter Store

In the same region, create three **Standard SecureString** parameters using the default `aws/ssm` key. Use the `ParameterPrefix` stack output as their prefix.

| Suffix | Value |
| --- | --- |
| `/config` | A JSON object with the keys below |
| `/tls-fullchain` | Publicly trusted PEM certificate and intermediate chain for the DNS name |
| `/tls-key` | Matching PEM private key |

The JSON keys are `DOMAIN`, `JWT_SECRET`, `MONGO_ROOT_PASSWORD`, `MONGO_APP_PASSWORD`, `ADMIN_DEFAULT_EMAIL`, `ADMIN_DEFAULT_PASSWORD`, and `ADMIN_DEFAULT_NAME`. Use only the hostname in `DOMAIN`, no scheme or path. Generate three different secrets using `openssl rand -hex 32` for JWT, Mongo root, and Mongo application credentials. Use a unique admin password with at least 16 characters.

Use a certificate issued through DNS validation so port 80 can stay closed. Each Standard parameter must fit within 4 KiB. Renew the certificate before expiry, update the two TLS parameters, and redeploy the same digest pair to load it. Keep production secret values out of Git and GitHub variables. EC2 reads them with its instance role and materializes root-only files on the encrypted disk.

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

After merging the workflows and Dockerfiles into both `main` branches, run each CI workflow if an initial image has not been published. Each workflow runs `npm ci`, lint, and the app build. Successful main builds publish immutable ECR images. There is no test suite step. Use the digest from each summary as the inputs to **Deploy HMS to EC2** in the backend repository. Review ECR scan findings before selecting a production release.

The workflow sends the versioned Ansible playbook to the instance over Systems Manager Run Command. Ansible configures Docker, pulls the two selected images, starts the services, and checks HTTPS through Nginx. It does not print parameter values. Verify the homepage, admin login, registration, and record retrieval over HTTPS with synthetic data first.

To roll back, dispatch the workflow with the previous pair of digests. The MongoDB volume stays in place. Check data compatibility before rolling back across a release that modified existing documents.

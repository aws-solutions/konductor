# Shared access model

The service uses attribute-based access control with one shared tenant policy instead of one role policy per tenant. The policy uses session tags `tenant` and `tier` from the verified token to control access.

## Session tags

- `tenant`: the tenant identifier, used to restrict access to objects under `tenants/<tenant-id>/` and metadata partition keys.
- `tier`: the tenant plan (standard or premium); premium tenants may write exports under `exports/<tenant-id>/`.

## Support access

Support staff use a separate role that can read metadata for all tenants but cannot write metadata or access document objects.

The bucket and table ARNs are kept in the deployment configuration.

/**
 * US-714: the enterprise_sso_config columns the browser may read.
 *
 * Every column except oidc_client_secret, which the browser holds no
 * privilege on: it is sealed at rest and written only through the
 * sso-config-secret edge function. `oidc_client_secret_set` says whether one
 * is saved. `.select('*')` (or a bare `.select()` after a write) would ask
 * for the secret and be refused, so select these.
 */
export const SSO_CONFIG_COLUMNS = [
  'id',
  'organization_id',
  'organization_name',
  'organization_domain',
  'sso_provider',
  'saml_entity_id',
  'saml_sso_url',
  'saml_slo_url',
  'saml_certificate',
  'saml_metadata_url',
  'saml_name_id_format',
  'oidc_client_id',
  'oidc_issuer',
  'oidc_authorization_endpoint',
  'oidc_token_endpoint',
  'oidc_userinfo_endpoint',
  'oidc_jwks_uri',
  'oidc_scopes',
  'attribute_mappings',
  'allowed_groups',
  'default_role',
  'auto_provision_users',
  'active',
  'verified_at',
  'last_used_at',
  'created_by',
  'created_at',
  'updated_at',
  'oidc_client_secret_set',
].join(', ');

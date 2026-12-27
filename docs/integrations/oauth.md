# Applications (OAuth)

An application asks a person for access to the bases they choose, and
gets a token for the REST API and the MCP endpoint. The person can take
it back at any time, and so can an administrator.

TableurDB gives the authorization code grant with PKCE (S256) and
refresh tokens, to applications an administrator registered. Nothing
else: no implicit grant, no device grant, no application that registers
itself.

## Register the application

Administration, Connections, Applications: a name, and the addresses
the application is sent back to, one per line (`https://…`, or `http://`
on the machine's own loopback). The page shows a client id (`tdbc_…`) and a
secret (`tdbs_…`), once.

## Where the addresses are

```sh
curl https://grid.example.org/.well-known/oauth-authorization-server
```

answers the addresses below and what they take, as RFC 8414 describes.

## Ask the person

Send the person's browser to:

```text
https://grid.example.org/oauth/authorize
  ?client_id=tdbc_…
  &redirect_uri=https://app.example.org/callback
  &code_challenge=<base64url(sha256(verifier))>
  &state=<a value the application checks on return>
```

The verifier is 43 to 128 characters (letters, digits, `-`, `.`, `_`, `~`)
the application keeps to itself.
The person signs in, chooses the bases, and whether the application may
only read. They are sent back to `redirect_uri` with `code` and `state`,
or with `error=access_denied`. The address must be one of those
registered, character for character.

A request that asks for anything else (`response_type` other than `code`,
`code_challenge_method` other than `S256`, a challenge that is not one) goes
straight back to that address with `error=unsupported_response_type` or
`error=invalid_request`, and nobody is asked.

## Exchange the code

Within ten minutes, once:

```sh
curl https://grid.example.org/oauth/token \
  -u 'tdbc_…:tdbs_…' \
  -d grant_type=authorization_code \
  -d code=tdbo_… \
  -d redirect_uri=https://app.example.org/callback \
  -d code_verifier=<the verifier>
```

```json
{
  "access_token": "tableurdb_…",
  "token_type": "Bearer",
  "expires_in": 2592000,
  "refresh_token": "tdbr_…"
}
```

The client proves itself with its id and secret, in the
`Authorization: Basic` header (as above) or as `client_id` and
`client_secret` in the body: one or the other, never both.

The access token is an API token like any other: `Authorization: Bearer
tableurdb_…` on `/api/v1` and `/mcp`, limited to the bases the person chose.
It lives as long as the instance lets a token live, thirty days unless
the policy is shorter.

A code given a second time is refused, and ends the grant it gave, its
renewals included: someone else holds it too, and nothing tells which of
the two is the application. The person's grant is then on the sign-in
trail as revoked, and the application asks the person again.

## Renew, and give back

```sh
curl https://grid.example.org/oauth/token -u 'tdbc_…:tdbs_…' \
  -d grant_type=refresh_token -d refresh_token=tdbr_…
```

answers a new pair; the earlier access token and refresh token stop
working. A refresh token lives ninety days and works once: given again,
it ends the grant, as a code given twice does, the new pair with it. An
application renews one grant from one place, one request at a time; one
that retries a renewal whose answer it lost asks the person again.

A grant lives, renewals included, the longest the instance lets a token
live, counted from the person's consent: a renewal ends there at the
latest, and `expires_in` says when; past it, the application asks the
person again.

```sh
curl https://grid.example.org/oauth/revoke -u 'tdbc_…:tdbs_…' -d token=tdbr_…
```

ends the grant: the refresh token and its access token, whichever of the
two is given. It answers 200 whether or not the token was still there.

These two addresses take 120 requests a minute per client address, apart
from people's sign-ins: a backend that renews its people's grants takes
nothing from theirs. Past that, they answer 429.

## Refusals

| Answer                       | When                                                                                                                                                                   |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 401 `invalid_client`         | The id or the secret is wrong, or the application was revoked                                                                                                          |
| 400 `invalid_grant`          | The code or the refresh token is wrong, used, expired, or was given for another address or verifier; or the grant has lived the longest the instance lets a token live |
| 400 `invalid_request`        | The secret was sent in the header and in the body                                                                                                                      |
| 400 `unsupported_grant_type` | Any grant but the two above                                                                                                                                            |
| 429                          | More than 120 requests a minute from one address                                                                                                                       |

The person finds the grant among their tokens (Account settings), named
after the application, and revokes it there. An administrator who
revokes the application ends every grant it was given.

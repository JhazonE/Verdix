import assert from 'node:assert/strict';
import { actorFrom } from '../../lib/audit-actor';

const withCookie = (cookie: string) => new Request('http://localhost/x', { headers: { cookie } });

// The id the request names wins over the back-office cookie.
assert.equal(actorFrom(withCookie('audit_actor=cookie-user'), ' body-user '), 'body-user');
// The cookie is found wherever it sits among the others.
assert.equal(actorFrom(withCookie('audit_actor=first')), 'first');
assert.equal(actorFrom(withCookie('theme=dark; audit_actor=second; z=1')), 'second');
assert.equal(actorFrom(withCookie('theme=dark;audit_actor=a%40b')), 'a@b');
// A cookie whose name merely ends the same way is not it.
assert.equal(actorFrom(withCookie('old_audit_actor=no')), null);
assert.equal(actorFrom(null), null);

console.log('✓ audit-actor');

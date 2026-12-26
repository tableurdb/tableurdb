-- The shipped circuits named neither Contributor nor Validator on a step: who
-- held one of these roles could take none, on any table whose circuit nobody
-- had drawn anew. A contributor submits what they wrote, as ADR 0124 said; a
-- validator approves and rejects in the two circuits that review. Locking,
-- signing and unlocking stay the owners'. A circuit a table already has as its
-- own is its owners' and is left as it is.
SELECT set_config('tableurdb.migrate', 'on', true);

INSERT INTO status_transition_grants (transition_id, role_key)
SELECT step.id, 'contributor'
  FROM status_transitions step
  JOIN status_circuits circuit ON circuit.id = step.circuit_id
 WHERE circuit.system
   AND step.key = 'submit'
UNION ALL
SELECT step.id, 'validator'
  FROM status_transitions step
  JOIN status_circuits circuit ON circuit.id = step.circuit_id
 WHERE circuit.system
   AND circuit.key IN ('simple_review', 'dual_approval')
   AND step.key IN ('approve', 'approve_first', 'approve_second', 'reject');

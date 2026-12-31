-- Students who were linked at least once keep their account when the last parent revokes.
-- Only accounts that never had a confirmed parent link are purged after the deadline.
CREATE OR REPLACE FUNCTION purge_unlinked_students() RETURNS integer
LANGUAGE plpgsql AS $$
DECLARE n integer;
BEGIN
    DELETE FROM users u
    WHERE u.role = 'student'
      AND u.account_status = 'pending_parent_link'
      AND u.activation_deadline < now()
      AND NOT EXISTS (
          SELECT 1
          FROM parent_student_link l
          JOIN student_profile s ON s.id = l.student_id
          WHERE s.user_id = u.id AND l.confirmed_at IS NOT NULL
      );
    GET DIAGNOSTICS n = ROW_COUNT;
    RETURN n;
END $$;
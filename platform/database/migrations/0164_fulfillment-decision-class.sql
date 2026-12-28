-- 0164_fulfillment-decision-class.sql (own-household matching plan, D-9)
-- owner: marketplace-fulfillment
--
-- The data class of fulfillment.fulfillment_decisions is CONFIDENTIAL: a reason can say how a person
-- is connected to a job. Comment only: no table, column, row, right or retention rule changes. The
-- retention registry says the same class; a test holds the two equal. Only SQL valid on PostgreSQL 16
-- and 18.

COMMENT ON TABLE fulfillment.fulfillment_decisions IS 'CONFIDENTIAL: a versioned policy decision of a request; append only.';

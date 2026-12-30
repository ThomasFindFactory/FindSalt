-- 30. dec. 2026: beskeder, der ikke nås i én kørsel (eller fejler midlertidigt), venter her til næste kørsel.
-- JSON {tid, haster, n} – selve teksten står i "besked". NULL = intet venter. Kun en ny kolonne, ingen data ændres.
ALTER TABLE subs ADD COLUMN venter TEXT;

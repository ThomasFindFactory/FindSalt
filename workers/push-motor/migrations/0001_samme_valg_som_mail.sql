-- 30. dec. 2026: push får de samme valg som mail ("Ikke saltet i X dage" og "Sæsonstart og nyt"),
-- og "Dagens status" sendes højst én gang om dagen. Kun nye kolonner – rører ingen eksisterende data.
ALTER TABLE subs ADD COLUMN dage INTEGER NOT NULL DEFAULT 0;
ALTER TABLE subs ADD COLUMN nyt INTEGER NOT NULL DEFAULT 0;
ALTER TABLE subs ADD COLUMN daglig_sendt TEXT NOT NULL DEFAULT '';

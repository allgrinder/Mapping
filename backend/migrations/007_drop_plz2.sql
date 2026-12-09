-- 2-stellige PLZ-Leitregionen werden nicht mehr geführt
DELETE FROM boundaries WHERE level = 'plz2';
DELETE FROM boundary_imports WHERE level = 'plz2';

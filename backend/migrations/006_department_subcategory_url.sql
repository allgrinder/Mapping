-- Erfassungsliste des Ministeriums: zuständige Abteilung, Unterkategorie (Freitext) und Webseite je Einrichtung;
-- Krisenszenario „Epidemische Lage (Pandemie)“ (wirkt flächig).
ALTER TABLE facilities ADD COLUMN department VARCHAR(120) NULL AFTER category_id, ADD COLUMN subcategory VARCHAR(120) NULL AFTER department, ADD COLUMN url VARCHAR(500) NULL AFTER city, ADD KEY ix_facilities_department (department);
-- nur in bestehenden Installationen (neue bekommen es über die Stammdaten, Seeder) – ans Ende der Reihenfolge
INSERT IGNORE INTO scenarios (name, color, symbol, area_wide, sort_order) SELECT 'Epidemische Lage (Pandemie)', '#1E7F46', 'cross', 1, MAX(sort_order) + 10 FROM scenarios HAVING COUNT(*) > 0;

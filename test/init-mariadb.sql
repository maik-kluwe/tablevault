-- Testbenutzer mit allen Rechten (die Tests legen Datenbanken, Benutzer und Rollen an und setzen SET GLOBAL).
CREATE USER IF NOT EXISTS 'test'@'%' IDENTIFIED BY 'test';
GRANT ALL ON *.* TO 'test'@'%' WITH GRANT OPTION;
CREATE USER IF NOT EXISTS 'test'@'localhost' IDENTIFIED BY 'test';
GRANT ALL ON *.* TO 'test'@'localhost' WITH GRANT OPTION;
CREATE DATABASE IF NOT EXISTS demo;
CREATE TABLE IF NOT EXISTS demo.t (id INT PRIMARY KEY) ENGINE=InnoDB;

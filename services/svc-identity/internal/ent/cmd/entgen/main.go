package main

import (
	"log"

	"entgo.io/ent/entc"
	"entgo.io/ent/entc/gen"
)

func main() {
	storage, err := gen.NewStorage("sql")
	if err != nil {
		log.Fatal(err)
	}
	sqlStorage := *storage
	// The embedded SQL migration owns the existing PostgreSQL schema.
	sqlStorage.SchemaMode &^= gen.Migrate
	if err := entc.Generate("./schema", &gen.Config{
		Storage:  &sqlStorage,
		Features: []gen.Feature{gen.FeatureUpsert, gen.FeatureLock},
	}); err != nil {
		log.Fatal(err)
	}
}

# PIE Trader gateway. Compiles with Maven, runs on a small Java 21.
FROM maven:3.9-eclipse-temurin-21-alpine AS build
WORKDIR /src
COPY pom.xml .
RUN mvn -q -B dependency:go-offline || true
COPY src ./src
RUN mvn -q -B -DskipTests package

FROM eclipse-temurin:21-jre-alpine
RUN addgroup -S pie && adduser -S pie -G pie
USER pie
WORKDIR /app
COPY --from=build /src/target/pietrader-gateway-*.jar app.jar
EXPOSE 8080
ENTRYPOINT ["java", "-jar", "app.jar"]

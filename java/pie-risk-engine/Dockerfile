# Multi-stage build: compile with Maven+JDK, run on a slim JRE.
FROM maven:3.9-eclipse-temurin-25-alpine AS build
WORKDIR /src
COPY pom.xml .
COPY src ./src
RUN mvn -q -DskipTests package

FROM eclipse-temurin:25-jre-alpine
RUN addgroup -S pie && adduser -S pie -G pie
USER pie
WORKDIR /app
COPY --from=build /src/target/pie-risk-engine-*.jar app.jar
ENV PIE_RISK_PORT=8080
EXPOSE 8080
# No SPRING_PROFILES_ACTIVE default here on purpose — compose/K8s must set
# one explicitly (see application.yml's own comment on this).
ENTRYPOINT ["java", "-jar", "app.jar"]
